import "server-only";
import { and, count, eq } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import { logger } from "@/lib/logger";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock } from "@/lib/time";
import { getOrderPaymentContext } from "@/modules/orders/queries";
import { getSetting } from "@/modules/settings/queries";
import { computeEffectivePixExpiresAt, createPixPaymentInputSchema, type CreatePixPaymentInput, type PaymentDto, type PaymentError } from "../dto";
import { emitPaymentEvent } from "../events";
import { authorizeOrderPaymentAccess, getPaymentActorAuditMeta, type PaymentActor } from "../policies";
import { resolveProviderForMethod } from "../providers/registry";
import { payment } from "../schema";
import { type PaymentCommandDeps, mapPayment, extractPgConstraint } from "./shared";

/**
 * Creates a Pix payment for an `AWAITING_PAYMENT` order with an active stock reservation (F3b-01 AC-3).
 * - Amount is ALWAYS taken from `order.total_cents` in the database.
 * - Idempotent by `idempotency_key` (`order:<id>:pix:<n>`).
 * - At most ONE `PENDING` Pix per order (enforced by check + partial unique index).
 */
export async function createPixPayment(
  actor: PaymentActor,
  rawInput: CreatePixPaymentInput,
  deps?: PaymentCommandDeps,
): Promise<Result<PaymentDto, PaymentError>> {
  const parsed = createPixPaymentInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados de pagamento inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const pixEnabled = await getSetting("payments.pix.enabled", {
    db,
    fresh: true,
  });
  if (!pixEnabled) {
    return err({
      code: "PaymentMethodDisabled",
      message: "Pagamento online via Pix está desabilitado.",
    });
  }

  const orderCtx = await getOrderPaymentContext(input.orderId, { db, clock });
  if (!orderCtx) {
    return err({
      code: "NotFound",
      message: "Pedido não encontrado.",
    });
  }

  const authz = authorizeOrderPaymentAccess(actor, orderCtx, {
    allowAccessLink: deps?.allowAccessLink,
  });
  if (isErr(authz)) {
    return authz;
  }

  // AC-3: idempotency fast-path when explicit key is supplied
  if (input.idempotencyKey) {
    const [existingByKey] = await db
      .select()
      .from(payment)
      .where(eq(payment.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (existingByKey) {
      if (existingByKey.orderId !== input.orderId) {
        return err({
          code: "Conflict",
          message: "Chave de idempotência já utilizada por outro pedido.",
        });
      }
      return ok(mapPayment(existingByKey));
    }
  }

  if (orderCtx.status !== "AWAITING_PAYMENT") {
    return err({
      code: "InvalidState",
      message: "O pedido não está aguardando pagamento.",
    });
  }

  if (
    !orderCtx.hasActiveReservation ||
    (orderCtx.expiresAt && orderCtx.expiresAt.getTime() <= now.getTime())
  ) {
    return err({
      code: "InvalidState",
      message: "A reserva de estoque deste pedido não está ativa.",
    });
  }

  // Fast-path guard: reject if there is already a PENDING Pix for this order
  const [existingPending] = await db
    .select({ id: payment.id })
    .from(payment)
    .where(
      and(
        eq(payment.orderId, orderCtx.id),
        eq(payment.method, "pix"),
        eq(payment.status, "PENDING"),
      ),
    )
    .limit(1);

  if (existingPending) {
    return err({
      code: "PendingPixExists",
      message:
        "Já existe uma cobrança Pix pendente para este pedido. Aguarde a expiração ou cancelamento antes de gerar outra.",
    });
  }

  const resolvedProvider = await resolveProviderForMethod("pix", {
    db,
    clock,
    env: deps?.env,
    providers: deps?.providers,
  });
  if (isErr(resolvedProvider)) {
    return resolvedProvider;
  }
  const provider = resolvedProvider.value;

  const pixTtlMinutes = await getSetting("payments.pixTtlMinutes", {
    db,
    fresh: true,
  });

  let idempotencyKey = input.idempotencyKey;
  if (!idempotencyKey) {
    const [cntRow] = await db
      .select({ total: count() })
      .from(payment)
      .where(and(eq(payment.orderId, orderCtx.id), eq(payment.method, "pix")));
    const nextAttempt = Number(cntRow?.total ?? 0) + 1;
    idempotencyKey = `order:${orderCtx.id}:pix:${nextAttempt}`;
  }

  const rawPixExpiresAt = new Date(now.getTime() + pixTtlMinutes * 60_000);
  const pixExpiresAt = computeEffectivePixExpiresAt(
    rawPixExpiresAt,
    orderCtx.expiresAt,
  );
  let createdAtProvider;
  try {
    createdAtProvider = await provider.createPix({
      orderId: orderCtx.id,
      orderNumber: orderCtx.number,
      amountCents: orderCtx.totalCents,
      idempotencyKey,
      expiresAt: pixExpiresAt,
    });
  } catch (error) {
    const providerCode =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "unknown";
    const userMessage =
      error &&
      typeof error === "object" &&
      "userMessage" in error &&
      typeof (error as { userMessage?: unknown }).userMessage === "string"
        ? (error as { userMessage: string }).userMessage
        : "Não foi possível gerar o Pix no momento. Tente novamente em instantes.";
    logger.warn(
      {
        provider: provider.name,
        orderId: orderCtx.id,
        providerErrorCode: providerCode,
      },
      "Provider createPix failed",
    );
    return err({
      code: "ProviderError",
      message: userMessage,
    });
  }

  try {
    const inserted = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(payment)
        .values({
          orderId: orderCtx.id,
          provider: provider.name,
          method: "pix",
          status: createdAtProvider.status,
          amountCents: orderCtx.totalCents,
          installments: 1,
          providerRef: createdAtProvider.providerRef,
          pixEmv: createdAtProvider.pixEmv,
          pixExpiresAt: createdAtProvider.pixExpiresAt,
          idempotencyKey,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      if (!row) {
        throw new Error("Failed to insert payment row");
      }

      await emitPaymentEvent(tx, {
        type: "payment.created",
        paymentId: row.id,
        payload: {
          orderId: row.orderId,
          unitId: orderCtx.unitId,
          provider: row.provider,
          method: row.method,
          amountCents: row.amountCents,
        },
      });

      await recordAudit(tx, {
        actor: getPaymentActorAuditMeta(actor),
        action: "payment.create_pix",
        entityType: "payment",
        entityId: row.id,
        unitId: orderCtx.unitId,
        payload: {
          orderId: row.orderId,
          provider: row.provider,
          amountCents: row.amountCents,
        },
      });

      return row;
    });

    return ok(mapPayment(inserted));
  } catch (error) {
    const { code, constraint } = extractPgConstraint(error);
    if (code === "23505") {
      if (constraint === "payment_idempotency_key_unique") {
        const [existing] = await db
          .select()
          .from(payment)
          .where(eq(payment.idempotencyKey, idempotencyKey))
          .limit(1);
        if (existing && existing.orderId === orderCtx.id) {
          return ok(mapPayment(existing));
        }
        return err({
          code: "Conflict",
          message: "Chave de idempotência já utilizada.",
        });
      }
      if (constraint === "payment_one_pending_pix_per_order_uidx") {
        return err({
          code: "PendingPixExists",
          message:
            "Já existe uma cobrança Pix pendente para este pedido. Aguarde a expiração ou cancelamento antes de gerar outra.",
        });
      }
    }
    throw error;
  }
}
