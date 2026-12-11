import "server-only";
import { eq } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock } from "@/lib/time";
import { buildAppUrl } from "@/lib/url";
import { extendReservation } from "@/modules/inventory/commands";
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { getSetting } from "@/modules/settings/queries";
import type { OrderAccessScope, OrderDto, OrderError } from "../dto";
import { emitOrderEvent } from "../events";
import { emailsForTransition, toWhatsAppNumber } from "../notifications";
import { authorizeStaffOrderAction, getOrderActorMeta, type OrderActor } from "../policies";
import { order } from "../schema";
import { mintAccessToken, VIEW_TOKEN_TTL_MS } from "../tokens";
import { type OrderCommandDeps, PREPARING_RESERVATION_HOLD_MS, checkOptimisticLock, mapOrder, lockOrderForUpdate, loadOrderItems, transitionOrderRow } from "./shared";

/**
 * Marks an `AWAITING_PAYMENT` order as `PAID` (called by payments module in 3b)
 * and extends its stock reservation (F3a-01).
 */
export async function markPaid(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    if (actor.realm !== "system") {
      const authz = authorizeStaffOrderAction(
        actor,
        "order.confirm_or_adjust",
        current.unitId,
      );
      if (isErr(authz)) return authz;
    }

    // F3b-01: idempotent when already PAID (e.g. duplicate webhook/job delivery)
    if (
      current.status === "PAID" &&
      (!deps?.expectedStatus ||
        deps.expectedStatus === "AWAITING_PAYMENT" ||
        deps.expectedStatus === "PAID")
    ) {
      const items = await loadOrderItems(tx, current.id);
      return ok(mapOrder(current, items));
    }

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: deps?.expectedStatus,
      expectedRevision: deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "PAID",
      actor,
      now,
      {
        patch: { paidAt: now },
        auditAction: "order.paid",
        auditExtra: { totalCents: current.totalCents },
      },
    );
    if (isErr(transitioned)) return transitioned;

    await extendReservation(tx, {
      referenceType: "order",
      referenceId: current.id,
      expiresAt: new Date(now.getTime() + PREPARING_RESERVATION_HOLD_MS),
    });

    await emitOrderEvent(tx, {
      type: "order.paid",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        totalCents: current.totalCents,
      },
    });

    for (const template of emailsForTransition(current.status, "PAID")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(transitioned.value, items));
  });
}

/**
 * Records a completed refund against an order (called exclusively by `modules/payments`
 * when `payments.process_refund` confirms completion, F3b-05 AC-3, AC-5, AC-6).
 * - Always respects SQL CHECK `order_refunded_le_total_chk` (`refunded_cents <= total_cents`).
 * - Transitions `CANCELLED -> REFUNDED` ONLY when the order is `CANCELLED` and the full paid
 *   amount has been refunded (no `order.refund_done` email here; sent once by `process_refund`).
 * - For non-cancelled orders (e.g. post-adjustment partial refund), updates `refunded_cents`
 *   without changing the order status.
 */
export async function recordOrderRefund(
  actor: OrderActor,
  input: {
    orderId: string;
    amountCents: number;
    isFullOrderRefund: boolean;
  },
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  if (actor.realm !== "system") {
    return err({
      code: "Forbidden",
      message: "Ação restrita ao sistema de pagamentos.",
    });
  }

  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    return err({
      code: "ValidationError",
      message: "Valor de reembolso inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const nextRefundedCents = Math.min(
      current.refundedCents + input.amountCents,
      current.totalCents,
    );

    if (current.status === "CANCELLED" && input.isFullOrderRefund) {
      const transitioned = await transitionOrderRow(
        tx,
        current,
        "REFUNDED",
        actor,
        now,
        {
          patch: { refundedCents: current.totalCents },
          auditAction: "order.refunded",
          auditExtra: {
            amountCents: input.amountCents,
            refundedCents: current.totalCents,
          },
        },
      );
      if (isErr(transitioned)) return transitioned;

      await emitOrderEvent(tx, {
        type: "order.refunded",
        orderId: current.id,
        payload: {
          unitId: current.unitId,
          refundedCents: current.totalCents,
          totalCents: current.totalCents,
        },
      });

      const items = await loadOrderItems(tx, current.id);
      return ok(mapOrder(transitioned.value, items));
    }

    const [updated] = await tx
      .update(order)
      .set({
        refundedCents: nextRefundedCents,
        updatedAt: now,
      })
      .where(eq(order.id, current.id))
      .returning();

    if (!updated) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.refund_recorded",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        amountCents: input.amountCents,
        refundedCents: nextRefundedCents,
        totalCents: current.totalCents,
      },
    });

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(updated, items));
  });
}

/**
 * Generates a `https://wa.me/<55...>?text=...` share link with a freshly minted
 * access token (`label: "whatsapp"`), order number, and link — NO item names (F3a-02 AC-14).
 * Rate limited to 1 link/min per order; audits `payment_link.minted` without token or phone.
 */
export async function buildWhatsAppShareLink(
  actor: OrderActor,
  orderId: string,
  scope: OrderAccessScope = "view",
  deps?: OrderCommandDeps,
): Promise<Result<{ url: string; expiresAt: string }, OrderError>> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.resend_payment_link",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const rl = await consume(
      `order:whatsapp_link:${current.id}`,
      { limit: 1, windowSeconds: 60 },
      { db: tx, clock },
    );
    if (!rl.allowed) {
      return err({
        code: "RateLimited",
        message: "Aguarde 1 minuto antes de gerar outro link para este pedido.",
      });
    }

    const phoneRes = toWhatsAppNumber(current.contactPhone);
    if (isErr(phoneRes)) {
      return err({
        code: "ValidationError",
        message: phoneRes.error.message,
      });
    }

    const now = clock.now();
    if (scope === "pay") {
      if (
        current.status !== "AWAITING_PAYMENT" ||
        !current.expiresAt ||
        current.expiresAt <= now
      ) {
        return err({
          code: "InvalidTransition",
          message:
            "O link de pagamento só pode ser enviado enquanto o pedido aguarda pagamento dentro do prazo.",
        });
      }
    }

    const scopes: OrderAccessScope[] =
      scope === "pay" ? ["view", "pay"] : ["view"];
    const defaultPayTtlMs =
      scope === "pay"
        ? (await getSetting("orders.paymentLinkTtlMinutes", {
            unitId: current.unitId,
            fresh: true,
            db: tx,
          })) *
          60 *
          1_000
        : VIEW_TOKEN_TTL_MS;
    const ttlMs =
      scope === "pay" && current.expiresAt
        ? Math.min(
            defaultPayTtlMs,
            Math.max(60_000, current.expiresAt.getTime() - now.getTime()),
          )
        : defaultPayTtlMs;

    const minted = await mintAccessToken(tx, current.id, {
      scopes,
      ttlMs,
      label: "whatsapp",
      clock,
    });

    const accessUrl = buildAppUrl(`/acesso/${minted.rawToken}`, {
      baseUrl: deps?.baseUrl,
    });
    const text =
      scope === "pay"
        ? `Olá! Seu pedido ${current.number} da Santa Luzia Farmácias foi confirmado. Acesse o link para pagar com Pix: ${accessUrl}`
        : `Olá! Acompanhe seu pedido ${current.number} da Santa Luzia Farmácias: ${accessUrl}`;
    const waUrl = `https://wa.me/${phoneRes.value}?text=${encodeURIComponent(text)}`;

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "payment_link.minted",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        channel: "whatsapp",
        scope,
        orderId: current.id,
      },
    });

    return ok({
      url: waUrl,
      expiresAt: minted.expiresAt.toISOString(),
    });
  });
}

/**
 * Re-enqueues the `order.payment_link` e-mail for an `AWAITING_PAYMENT` order (F3b-02 AC-9).
 * - Requires `order.resend_payment_link` on the order's unit (cross-unit returns `NotFound`).
 * - Rate limited to 1/min per order.
 * - The send-time e-mail handler mints a fresh `pay`+`view` token and revokes prior unused
 *   `email:order.payment_link` tokens (ADR-010).
 */
export async function resendPaymentLinkEmail(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<{ queued: true }, OrderError>> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.resend_payment_link",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    if (
      current.status !== "AWAITING_PAYMENT" ||
      !current.expiresAt ||
      current.expiresAt <= now
    ) {
      return err({
        code: "InvalidTransition",
        message:
          "O link de pagamento só pode ser reenviado enquanto o pedido aguarda pagamento dentro do prazo.",
      });
    }

    const rl = await consume(
      `order:resend_payment_link:${current.id}`,
      { limit: 1, windowSeconds: 60 },
      { db: tx, clock },
    );
    if (!rl.allowed) {
      return err({
        code: "RateLimited",
        message:
          "Aguarde 1 minuto antes de reenviar o link de pagamento para este pedido.",
      });
    }

    const resendBucket = Math.floor(now.getTime() / 1_000);
    await enqueueOrderEmail(
      tx,
      {
        template: "order.payment_link",
        orderId: current.id,
        revision: current.revision,
        dedupeKey: `email:order.payment_link:${current.id}:resend:${resendBucket}`,
      },
      deps?.jobQueue,
    );

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "payment_link.resent",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        channel: "email",
        orderId: current.id,
      },
    });

    return ok({ queued: true as const });
  });
}
