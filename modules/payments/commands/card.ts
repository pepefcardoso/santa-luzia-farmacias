import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, gt } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import { logger } from "@/lib/logger";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock } from "@/lib/time";
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { markPaid } from "@/modules/orders/commands";
import { getOrderPaymentContext } from "@/modules/orders/queries";
import { getSetting } from "@/modules/settings/queries";
import { CARD_DECLINED_GENERIC_MESSAGE, CARD_LOCKOUT_WINDOW_MS, CARD_MAX_FAILED_ATTEMPTS, isValidInstallmentCount, startCardPaymentInputSchema, type PaymentError, type StartCardPaymentInput, type StartCardPaymentResultDto } from "../dto";
import { emitPaymentEvent } from "../events";
import { authorizeOrderPaymentAccess, getPaymentActorAuditMeta, PAYMENT_SYSTEM_ACTOR, type PaymentActor } from "../policies";
import { resolveProviderForMethod } from "../providers/registry";
import { payment, type PaymentRow } from "../schema";
import { assertValidPaymentTransition } from "../state-machine";
import { type PaymentCommandDeps, mapPayment, extractPgConstraint, createDivergenceRefundAndAlert } from "./shared";

function computeCardTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Internal, PII-free card failure code (never shown to the customer). */
function sanitizeCardFailureCode(
  raw: string | null | undefined,
  fallback: string,
): string {
  const cleaned = (raw ?? "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Initiates a credit card payment for an `AWAITING_PAYMENT` order (F3c-01).
 * - Accepts ONLY an opaque provider token + installments + optional attemptId (no PAN/CVV/expiry/holder).
 * - Amount is ALWAYS read from `order.total_cents` in DB; installments validated server-side (AC-5).
 * - Enforces 3 failed attempts / 30 min lockout per order using durable `payment` rows + injectable clock (AC-4).
 * - Idempotent by `order:<id>:card:<attempt>` and rejects reused tokens via SHA-256 `token_hash` unique index (AC-7).
 * - Transitions `PENDING -> PAID | IN_REVIEW | FAILED` via `assertValidPaymentTransition`; returns generic decline text (AC-3).
 */
export async function startCardPayment(
  actor: PaymentActor,
  rawInput: StartCardPaymentInput,
  deps?: PaymentCommandDeps,
): Promise<Result<StartCardPaymentResultDto, PaymentError>> {
  const parsed = startCardPaymentInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados de pagamento com cartão inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const cardEnabled = await getSetting("payments.card.enabled", {
    db,
    fresh: true,
  });
  if (!cardEnabled) {
    return err({
      code: "PaymentMethodDisabled",
      message: "Pagamento online com cartão de crédito está desabilitado.",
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

  const attemptId = input.attemptId ?? randomUUID();
  const idempotencyKey = `order:${orderCtx.id}:card:${attemptId}`;
  const tokenHash = computeCardTokenHash(input.token);

  // AC-7 fast-path: same idempotencyKey returns existing payment for the same order
  if (input.attemptId) {
    const [existingByKey] = await db
      .select()
      .from(payment)
      .where(eq(payment.idempotencyKey, idempotencyKey))
      .limit(1);

    if (existingByKey) {
      if (existingByKey.orderId !== orderCtx.id) {
        return err({
          code: "Conflict",
          message: "Chave de idempotência já utilizada por outro pedido.",
        });
      }
      return ok({
        payment: mapPayment(existingByKey),
        customerMessage:
          existingByKey.status === "FAILED"
            ? CARD_DECLINED_GENERIC_MESSAGE
            : null,
        lockedUntilIso: null,
      });
    }
  }

  // AC-7 fast-path: detect reused card token across different charges
  const [existingByToken] = await db
    .select()
    .from(payment)
    .where(eq(payment.tokenHash, tokenHash))
    .limit(1);

  if (existingByToken) {
    if (
      existingByToken.orderId === orderCtx.id &&
      existingByToken.idempotencyKey === idempotencyKey
    ) {
      return ok({
        payment: mapPayment(existingByToken),
        customerMessage:
          existingByToken.status === "FAILED"
            ? CARD_DECLINED_GENERIC_MESSAGE
            : null,
        lockedUntilIso: null,
      });
    }
    return err({
      code: "TokenReused",
      message:
        "Este pagamento já foi processado ou o token expirou. Informe os dados do cartão novamente.",
    });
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
      message: "O prazo deste link de pagamento expirou.",
    });
  }

  // Avoid duplicate card charges while an antifraud IN_REVIEW payment is open
  const [existingInReview] = await db
    .select()
    .from(payment)
    .where(
      and(
        eq(payment.orderId, orderCtx.id),
        eq(payment.method, "credit_card"),
        eq(payment.status, "IN_REVIEW"),
      ),
    )
    .limit(1);

  if (existingInReview) {
    return ok({
      payment: mapPayment(existingInReview),
      customerMessage: null,
      lockedUntilIso: null,
    });
  }

  // AC-4: 3 failed card attempts in 30 min window per order -> lockout
  const windowStart = new Date(now.getTime() - CARD_LOCKOUT_WINDOW_MS);
  const recentFailures = await db
    .select({ id: payment.id, createdAt: payment.createdAt })
    .from(payment)
    .where(
      and(
        eq(payment.orderId, orderCtx.id),
        eq(payment.method, "credit_card"),
        eq(payment.status, "FAILED"),
        gt(payment.createdAt, windowStart),
      ),
    )
    .orderBy(desc(payment.createdAt))
    .limit(CARD_MAX_FAILED_ATTEMPTS);

  if (recentFailures.length >= CARD_MAX_FAILED_ATTEMPTS) {
    const retryAfterIso = new Date(
      recentFailures[0]!.createdAt.getTime() + CARD_LOCKOUT_WINDOW_MS,
    ).toISOString();
    return err({
      code: "CardAttemptsLocked",
      message:
        "Muitas tentativas sem sucesso para este pedido. Aguarde antes de tentar novamente.",
      retryAfterIso,
    });
  }

  const resolvedProvider = await resolveProviderForMethod("credit_card", {
    db,
    clock,
    env: deps?.env,
    providers: deps?.providers,
  });
  if (isErr(resolvedProvider)) {
    return resolvedProvider;
  }
  const provider = resolvedProvider.value;

  if (!provider.capabilities.creditCard) {
    return err({
      code: "ProviderNotSupported",
      message: "O provedor configurado ainda não suporta pagamento com cartão.",
    });
  }

  const [maxInstallmentsSetting, minInstallmentCents, statementDescriptor] =
    await Promise.all([
      getSetting("payments.card.maxInstallments", { db, fresh: true }),
      getSetting("payments.card.minInstallmentCents", { db, fresh: true }),
      getSetting("payments.card.statementDescriptor", { db, fresh: true }),
    ]);

  // AC-5: validate installments strictly on the server against order total in DB
  const effectiveMaxInstallments = Math.min(
    maxInstallmentsSetting,
    provider.capabilities.maxInstallments,
  );
  if (
    !isValidInstallmentCount(
      orderCtx.totalCents,
      input.installments,
      effectiveMaxInstallments,
      minInstallmentCents,
    )
  ) {
    return err({
      code: "InvalidInstallments",
      message: "Opção de parcelamento inválida para o valor deste pedido.",
    });
  }

  // Reserve idempotency_key + token_hash BEFORE calling provider to prevent concurrent double charges (AC-7)
  let placeholder: PaymentRow;
  try {
    const [inserted] = await db
      .insert(payment)
      .values({
        orderId: orderCtx.id,
        provider: provider.name,
        method: "credit_card",
        status: "PENDING",
        amountCents: orderCtx.totalCents,
        installments: input.installments,
        providerRef: `pending:${idempotencyKey}`,
        idempotencyKey,
        tokenHash,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!inserted) {
      throw new Error("Failed to insert pending card payment");
    }
    placeholder = inserted;
  } catch (error) {
    const { code, constraint } = extractPgConstraint(error);
    if (code === "23505") {
      if (constraint === "payment_token_hash_uidx") {
        return err({
          code: "TokenReused",
          message:
            "Este pagamento já foi processado ou o token expirou. Informe os dados do cartão novamente.",
        });
      }
      if (constraint === "payment_idempotency_key_unique") {
        const [existing] = await db
          .select()
          .from(payment)
          .where(eq(payment.idempotencyKey, idempotencyKey))
          .limit(1);
        if (existing && existing.orderId === orderCtx.id) {
          return ok({
            payment: mapPayment(existing),
            customerMessage:
              existing.status === "FAILED"
                ? CARD_DECLINED_GENERIC_MESSAGE
                : null,
            lockedUntilIso: null,
          });
        }
      }
    }
    throw error;
  }

  // Call external payment provider with ONLY opaque token + server-verified amount/installments
  let chargeResult;
  try {
    chargeResult = await provider.createCardCharge({
      orderId: orderCtx.id,
      orderNumber: orderCtx.number,
      amountCents: orderCtx.totalCents,
      installments: input.installments,
      cardToken: input.token,
      idempotencyKey,
      statementDescriptor,
    });
  } catch (error) {
    const rawCode =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code)
        : "provider_error";
    const safeCode = sanitizeCardFailureCode(rawCode, "provider_error");

    assertValidPaymentTransition("PENDING", "FAILED");
    const [failedRow] = await db
      .update(payment)
      .set({
        status: "FAILED",
        failureCode: safeCode,
        updatedAt: now,
      })
      .where(eq(payment.id, placeholder.id))
      .returning();

    logger.warn(
      {
        provider: provider.name,
        orderId: orderCtx.id,
        paymentId: placeholder.id,
        failureCode: safeCode,
      },
      "Provider createCardCharge threw an error",
    );

    if (rawCode === "TokenReused") {
      return err({
        code: "TokenReused",
        message:
          "Este pagamento já foi processado ou o token expirou. Informe os dados do cartão novamente.",
      });
    }

    const lockedUntilIso =
      recentFailures.length + 1 >= CARD_MAX_FAILED_ATTEMPTS
        ? new Date(now.getTime() + CARD_LOCKOUT_WINDOW_MS).toISOString()
        : null;

    return ok({
      payment: mapPayment(failedRow ?? placeholder),
      customerMessage: CARD_DECLINED_GENERIC_MESSAGE,
      lockedUntilIso,
    });
  }

  const targetStatus = chargeResult.status;
  if (
    targetStatus !== "PAID" &&
    targetStatus !== "IN_REVIEW" &&
    targetStatus !== "FAILED"
  ) {
    assertValidPaymentTransition("PENDING", "FAILED");
    const [failedRow] = await db
      .update(payment)
      .set({
        status: "FAILED",
        providerRef: chargeResult.providerRef,
        failureCode: "unexpected_provider_status",
        updatedAt: now,
      })
      .where(eq(payment.id, placeholder.id))
      .returning();

    return ok({
      payment: mapPayment(failedRow ?? placeholder),
      customerMessage: CARD_DECLINED_GENERIC_MESSAGE,
      lockedUntilIso:
        recentFailures.length + 1 >= CARD_MAX_FAILED_ATTEMPTS
          ? new Date(now.getTime() + CARD_LOCKOUT_WINDOW_MS).toISOString()
          : null,
    });
  }

  assertValidPaymentTransition("PENDING", targetStatus);
  const sanitizedFailureCode =
    targetStatus === "FAILED"
      ? sanitizeCardFailureCode(chargeResult.failureCode, "card_declined")
      : null;

  const finalRow = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(payment)
      .set({
        status: targetStatus,
        providerRef: chargeResult.providerRef,
        paidAt: targetStatus === "PAID" ? now : null,
        failureCode: sanitizedFailureCode,
        updatedAt: now,
      })
      .where(eq(payment.id, placeholder.id))
      .returning();

    const effective = updated ?? placeholder;

    await emitPaymentEvent(tx, {
      type: "payment.created",
      paymentId: effective.id,
      payload: {
        orderId: orderCtx.id,
        unitId: orderCtx.unitId,
        provider: provider.name,
        method: "credit_card",
        amountCents: orderCtx.totalCents,
        installments: input.installments,
      },
    });

    await emitPaymentEvent(tx, {
      type: "payment.status_changed",
      paymentId: effective.id,
      payload: {
        orderId: orderCtx.id,
        provider: provider.name,
        fromStatus: "PENDING",
        toStatus: targetStatus,
        source: "direct_card_charge",
      },
    });

    await recordAudit(tx, {
      actor: getPaymentActorAuditMeta(actor),
      action:
        targetStatus === "FAILED"
          ? "payment.card_failed"
          : targetStatus === "IN_REVIEW"
            ? "payment.card_in_review"
            : "payment.card_paid",
      entityType: "payment",
      entityId: effective.id,
      unitId: orderCtx.unitId,
      payload: {
        orderId: orderCtx.id,
        provider: provider.name,
        method: "credit_card",
        status: targetStatus,
        amountCents: orderCtx.totalCents,
        installments: input.installments,
        ...(sanitizedFailureCode ? { failureCode: sanitizedFailureCode } : {}),
      },
    });

    if (targetStatus === "PAID") {
      if (chargeResult.amountCents !== orderCtx.totalCents) {
        await tx
          .update(payment)
          .set({
            needsReview: true,
            reviewReason: "amount_mismatch",
            updatedAt: now,
          })
          .where(eq(payment.id, effective.id));

        await emitPaymentEvent(tx, {
          type: "payment.needs_review",
          paymentId: effective.id,
          payload: {
            orderId: orderCtx.id,
            unitId: orderCtx.unitId,
            expectedCents: orderCtx.totalCents,
            paidCents: chargeResult.amountCents,
            reason: "amount_mismatch",
          },
        });

        await enqueueOrderEmail(
          tx,
          {
            template: "order.payment_divergence_alert",
            orderId: orderCtx.id,
            revision: orderCtx.revision,
            dedupeKey: `email:order.payment_divergence_alert:${effective.id}`,
          },
          deps?.jobQueue,
        );
      } else {
        const paidOrderRes = await markPaid(PAYMENT_SYSTEM_ACTOR, orderCtx.id, {
          db: tx as unknown as AppDatabase,
          clock,
          expectedStatus: "AWAITING_PAYMENT",
          jobQueue: deps?.jobQueue,
        });

        if (isErr(paidOrderRes)) {
          const refreshedOrder = await getOrderPaymentContext(orderCtx.id, {
            db: tx,
            clock,
          });
          await createDivergenceRefundAndAlert(tx, {
            paymentRow: effective,
            orderId: orderCtx.id,
            orderUnitId: orderCtx.unitId,
            orderRevision: refreshedOrder?.revision ?? orderCtx.revision,
            orderStatus: refreshedOrder?.status ?? "UNKNOWN",
            paidAmountCents: chargeResult.amountCents,
            now,
            jobQueue: deps?.jobQueue,
          });
        } else {
          await emitPaymentEvent(tx, {
            type: "payment.paid",
            paymentId: effective.id,
            payload: {
              orderId: orderCtx.id,
              unitId: orderCtx.unitId,
              provider: provider.name,
              amountCents: chargeResult.amountCents,
              source: "direct_card_charge",
            },
          });
        }
      }
    }

    return effective;
  });

  if (targetStatus === "FAILED") {
    logger.info(
      {
        orderId: orderCtx.id,
        paymentId: finalRow.id,
        provider: provider.name,
        failureCode: sanitizedFailureCode,
      },
      "Card charge failed",
    );
  }

  const lockedUntilIso =
    targetStatus === "FAILED" &&
    recentFailures.length + 1 >= CARD_MAX_FAILED_ATTEMPTS
      ? new Date(now.getTime() + CARD_LOCKOUT_WINDOW_MS).toISOString()
      : null;

  return ok({
    payment: mapPayment(finalRow),
    customerMessage:
      targetStatus === "FAILED" ? CARD_DECLINED_GENERIC_MESSAGE : null,
    lockedUntilIso,
  });
}
