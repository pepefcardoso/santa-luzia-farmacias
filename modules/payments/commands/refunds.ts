import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { cents, formatBrl } from "@/lib/money";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { defaultJobQueue } from "@/modules/jobs/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { recordOrderRefund } from "@/modules/orders/commands";
import { getOrderPaymentContext } from "@/modules/orders/queries";
import { computeRefundableBalanceCents, PROCESS_REFUND_JOB_NAME, processRefundJobPayloadSchema, requestRefundInputSchema, retryRefundInputSchema, type PaymentError, type ProcessRefundResultDto, type RefundDto, type RequestRefundInput, type RetryRefundInput } from "../dto";
import { emitPaymentEvent } from "../events";
import { authorizeStaffPaymentAction, getPaymentActorAuditMeta, PAYMENT_SYSTEM_ACTOR, type PaymentActor } from "../policies";
import { resolveProviderByName } from "../providers/registry";
import { sanitizeFailureCode } from "../refund-helpers";
import { payment, refund, type PaymentRow } from "../schema";
import { assertValidPaymentTransition, assertValidRefundTransition, canTransitionPayment, nextPaymentRefundStatus } from "../state-machine";
import { type PaymentCommandDeps, mapRefund, registeredProcessRefundQueues, ensureProcessRefundSchemaRegistered } from "./shared";

/**
 * Registers the `payments.process_refund` handler on a `JobQueue` (wired in `app/_composition/jobs.ts`).
 */
export function registerPaymentProcessRefundHandler(
  queue: JobQueue = defaultJobQueue,
  deps?: Omit<PaymentCommandDeps, "jobQueue">,
): void {
  registeredProcessRefundQueues.add(queue);
  queue.registerHandler(
    PROCESS_REFUND_JOB_NAME,
    processRefundJobPayloadSchema,
    async (data, ctx) => {
      const res = await processRefund(data.refundId, {
        ...deps,
        clock: deps?.clock ?? ctx.clock,
        jobQueue: queue,
        attempt: ctx.attempts,
        maxAttempts: ctx.maxAttempts,
      });
      if (isErr(res)) {
        throw new Error(res.error.code);
      }
    },
    { timeoutMs: 60_000 },
  );
}

/**
 * Internal helper invoked by `modules/orders` inside the SAME transaction when:
 * - A paid online order is cancelled (full remaining balance, F3b-05 AC-5), or
 * - A paid online order is revised downward (difference in cents, F3b-05 AC-6).
 * Idempotent by `idempotencyKey`; locks payment row `FOR UPDATE`.
 */
export async function requestAutomaticOrderRefund(
  tx: DbExecutor,
  params: {
    orderId: string;
    unitId: string;
    reason: "order_cancelled" | "order_adjusted";
    idempotencyKey: string;
    amountCents?: number;
  },
  deps?: { clock?: Clock; jobQueue?: JobQueue },
): Promise<string | null> {
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const queue = deps?.jobQueue ?? defaultJobQueue;

  const [existing] = await tx
    .select({ id: refund.id })
    .from(refund)
    .where(eq(refund.idempotencyKey, params.idempotencyKey))
    .limit(1);
  if (existing) {
    return existing.id;
  }

  const paidPayments = await tx
    .select()
    .from(payment)
    .where(
      and(
        eq(payment.orderId, params.orderId),
        inArray(payment.status, ["PAID", "PARTIALLY_REFUNDED"]),
      ),
    )
    .orderBy(asc(payment.createdAt), asc(payment.id))
    .for("update");

  const targetPayment = paidPayments[0];
  if (!targetPayment) {
    return null;
  }

  const existingRefunds = await tx
    .select({ amountCents: refund.amountCents, status: refund.status })
    .from(refund)
    .where(eq(refund.paymentId, targetPayment.id));

  const balance = computeRefundableBalanceCents(
    targetPayment.amountCents,
    existingRefunds,
  );
  const requestedAmount =
    params.amountCents !== undefined
      ? Math.min(params.amountCents, balance)
      : balance;

  if (requestedAmount <= 0) {
    return null;
  }

  ensureProcessRefundSchemaRegistered(queue);

  const [inserted] = await tx
    .insert(refund)
    .values({
      paymentId: targetPayment.id,
      orderId: params.orderId,
      amountCents: requestedAmount,
      status: "requested",
      idempotencyKey: params.idempotencyKey,
      reason: params.reason,
      requestedBy: PAYMENT_SYSTEM_ACTOR.id,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({
      target: refund.idempotencyKey,
      where: sql`${refund.idempotencyKey} IS NOT NULL`,
    })
    .returning();

  if (!inserted) {
    const [raced] = await tx
      .select({ id: refund.id })
      .from(refund)
      .where(eq(refund.idempotencyKey, params.idempotencyKey))
      .limit(1);
    return raced?.id ?? null;
  }

  await queue.enqueue(
    tx,
    PROCESS_REFUND_JOB_NAME,
    { refundId: inserted.id },
    {
      dedupeKey: `${PROCESS_REFUND_JOB_NAME}:${inserted.id}:0`,
      maxAttempts: 5,
      runAt: now,
    },
  );

  await emitPaymentEvent(tx, {
    type: "refund.requested",
    paymentId: targetPayment.id,
    payload: {
      refundId: inserted.id,
      orderId: params.orderId,
      unitId: params.unitId,
      amountCents: inserted.amountCents,
      reason: params.reason,
    },
  });

  await recordAudit(tx, {
    actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
    action: "payment.refund_requested",
    entityType: "refund",
    entityId: inserted.id,
    unitId: params.unitId,
    payload: {
      paymentId: targetPayment.id,
      orderId: params.orderId,
      amountCents: inserted.amountCents,
      reason: params.reason,
    },
  });

  return inserted.id;
}

/**
 * Requests a manual full or partial refund for an order (F3b-05 AC-3, AC-7).
 * - Authorized ONLY for unit `manager` or `admin` (`payment.refund`); cross-unit gets `NotFound` (404).
 * - Locks the target `payment` row `FOR UPDATE` during balance computation to prevent concurrent
 *   refunds from exceeding the paid amount.
 * - Enqueues `payments.process_refund` in the same transaction.
 */
export async function requestRefund(
  actor: PaymentActor,
  rawInput: RequestRefundInput,
  deps?: PaymentCommandDeps,
): Promise<Result<RefundDto, PaymentError>> {
  const parsed = requestRefundInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados de reembolso inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const queue = deps?.jobQueue ?? defaultJobQueue;

  const orderCtx = await getOrderPaymentContext(input.orderId, { db, clock });
  if (!orderCtx) {
    return err({
      code: "NotFound",
      message: "Pedido não encontrado.",
    });
  }

  const authz = authorizeStaffPaymentAction(
    actor,
    "payment.refund",
    orderCtx.unitId,
  );
  if (isErr(authz)) {
    return authz;
  }

  ensureProcessRefundSchemaRegistered(queue);

  return db.transaction(async (tx) => {
    if (input.idempotencyKey) {
      const [existing] = await tx
        .select()
        .from(refund)
        .where(eq(refund.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existing) {
        if (existing.orderId !== input.orderId) {
          return err({
            code: "Conflict",
            message: "Chave de idempotência já utilizada por outro pedido.",
          });
        }
        return ok(mapRefund(existing));
      }
    }

    const paymentFilter = input.paymentId
      ? and(
          eq(payment.orderId, orderCtx.id),
          eq(payment.id, input.paymentId),
          inArray(payment.status, ["PAID", "PARTIALLY_REFUNDED"]),
        )
      : and(
          eq(payment.orderId, orderCtx.id),
          inArray(payment.status, ["PAID", "PARTIALLY_REFUNDED"]),
        );

    // Lock refundable payments deterministically to serialize concurrent refund requests (AC-3)
    const refundablePayments = await tx
      .select()
      .from(payment)
      .where(paymentFilter)
      .orderBy(asc(payment.createdAt), asc(payment.id))
      .for("update");

    if (refundablePayments.length === 0) {
      return err({
        code: "InvalidState",
        message: "Este pedido não possui pagamento elegível para reembolso.",
      });
    }

    let chosenPayment: PaymentRow | null = null;
    let maxBalance = 0;

    for (const candidate of refundablePayments) {
      const existingRefunds = await tx
        .select({ amountCents: refund.amountCents, status: refund.status })
        .from(refund)
        .where(eq(refund.paymentId, candidate.id));
      const balance = computeRefundableBalanceCents(
        candidate.amountCents,
        existingRefunds,
      );
      if (balance > maxBalance) {
        maxBalance = balance;
      }
      if (balance >= input.amountCents) {
        chosenPayment = candidate;
        break;
      }
    }

    if (!chosenPayment) {
      return err({
        code: "ValidationError",
        message:
          maxBalance === 0
            ? "Não há saldo reembolsável disponível para este pagamento."
            : `Valor solicitado excede o saldo reembolsável disponível (${formatBrl(cents(maxBalance))}).`,
      });
    }

    const [inserted] = await tx
      .insert(refund)
      .values({
        paymentId: chosenPayment.id,
        orderId: orderCtx.id,
        amountCents: input.amountCents,
        status: "requested",
        idempotencyKey: input.idempotencyKey ?? null,
        reason: input.reason,
        requestedBy: actor.realm === "anon" ? "anon" : actor.id,
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!inserted) {
      throw new Error("Failed to insert refund row");
    }

    await queue.enqueue(
      tx,
      PROCESS_REFUND_JOB_NAME,
      { refundId: inserted.id },
      {
        dedupeKey: `${PROCESS_REFUND_JOB_NAME}:${inserted.id}:0`,
        maxAttempts: 5,
        runAt: now,
      },
    );

    await emitPaymentEvent(tx, {
      type: "refund.requested",
      paymentId: chosenPayment.id,
      payload: {
        refundId: inserted.id,
        orderId: orderCtx.id,
        unitId: orderCtx.unitId,
        amountCents: inserted.amountCents,
      },
    });

    await recordAudit(tx, {
      actor: getPaymentActorAuditMeta(actor),
      action: "payment.refund_requested",
      entityType: "refund",
      entityId: inserted.id,
      unitId: orderCtx.unitId,
      payload: {
        paymentId: chosenPayment.id,
        orderId: orderCtx.id,
        amountCents: inserted.amountCents,
      },
    });

    return ok(mapRefund(inserted));
  });
}

/**
 * Re-queues a definitively `failed` refund for another idempotent attempt (F3b-05 AC-8).
 * Restricted to unit `manager` or `admin` (`payment.refund`; cross-unit returns `NotFound`).
 */
export async function retryRefund(
  actor: PaymentActor,
  rawInput: RetryRefundInput,
  deps?: PaymentCommandDeps,
): Promise<Result<RefundDto, PaymentError>> {
  const parsed = retryRefundInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Reembolso inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const queue = deps?.jobQueue ?? defaultJobQueue;

  const [existing] = await db
    .select()
    .from(refund)
    .where(eq(refund.id, parsed.data.refundId))
    .limit(1);

  if (!existing) {
    return err({
      code: "NotFound",
      message: "Reembolso não encontrado.",
    });
  }

  const orderCtx = await getOrderPaymentContext(existing.orderId, {
    db,
    clock,
  });
  if (!orderCtx) {
    return err({
      code: "NotFound",
      message: "Reembolso não encontrado.",
    });
  }

  const authz = authorizeStaffPaymentAction(
    actor,
    "payment.refund",
    orderCtx.unitId,
  );
  if (isErr(authz)) {
    return authz;
  }

  ensureProcessRefundSchemaRegistered(queue);

  return db.transaction(async (tx) => {
    const [lockedRefund] = await tx
      .select()
      .from(refund)
      .where(eq(refund.id, parsed.data.refundId))
      .for("update");

    if (!lockedRefund) {
      return err({ code: "NotFound", message: "Reembolso não encontrado." });
    }

    if (lockedRefund.status !== "failed") {
      return err({
        code: "InvalidState",
        message: "Apenas reembolsos com falha podem ser reenviados.",
      });
    }

    const [lockedPayment] = await tx
      .select()
      .from(payment)
      .where(eq(payment.id, lockedRefund.paymentId))
      .for("update");

    if (
      !lockedPayment ||
      (lockedPayment.status !== "PAID" &&
        lockedPayment.status !== "PARTIALLY_REFUNDED")
    ) {
      return err({
        code: "InvalidState",
        message: "O pagamento associado não aceita mais reembolso.",
      });
    }

    const paymentRefunds = await tx
      .select({ amountCents: refund.amountCents, status: refund.status })
      .from(refund)
      .where(eq(refund.paymentId, lockedPayment.id));

    const availableBalance = computeRefundableBalanceCents(
      lockedPayment.amountCents,
      paymentRefunds,
    );
    if (lockedRefund.amountCents > availableBalance) {
      return err({
        code: "ValidationError",
        message: `Saldo reembolsável insuficiente para reenviar (${formatBrl(cents(availableBalance))}).`,
      });
    }

    assertValidRefundTransition(lockedRefund.status, "requested");

    const [updated] = await tx
      .update(refund)
      .set({
        status: "requested",
        failureCode: null,
        updatedAt: now,
      })
      .where(eq(refund.id, lockedRefund.id))
      .returning();

    if (!updated) {
      throw new Error("Failed to update refund row on retry");
    }

    await queue.enqueue(
      tx,
      PROCESS_REFUND_JOB_NAME,
      { refundId: updated.id },
      {
        dedupeKey: `${PROCESS_REFUND_JOB_NAME}:${updated.id}:retry:${updated.attempts}:${Math.floor(now.getTime() / 1_000)}`,
        maxAttempts: 5,
        runAt: now,
      },
    );

    await emitPaymentEvent(tx, {
      type: "refund.retried",
      paymentId: lockedPayment.id,
      payload: {
        refundId: updated.id,
        orderId: orderCtx.id,
        unitId: orderCtx.unitId,
        amountCents: updated.amountCents,
        previousAttempts: updated.attempts,
      },
    });

    await recordAudit(tx, {
      actor: getPaymentActorAuditMeta(actor),
      action: "payment.refund_retried",
      entityType: "refund",
      entityId: updated.id,
      unitId: orderCtx.unitId,
      payload: {
        paymentId: lockedPayment.id,
        orderId: orderCtx.id,
        amountCents: updated.amountCents,
      },
    });

    return ok(mapRefund(updated));
  });
}

async function markRefundFailedDefinitively(
  db: AppDatabase,
  params: {
    refundId: string;
    paymentId: string;
    orderId: string;
    failureCode: string;
    attemptNumber: number;
    now: Date;
    clock: Clock;
    jobQueue?: JobQueue;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(refund)
      .where(eq(refund.id, params.refundId))
      .for("update");
    if (!locked || locked.status === "done" || locked.status === "failed") {
      return;
    }

    assertValidRefundTransition(locked.status, "failed");

    await tx
      .update(refund)
      .set({
        status: "failed",
        failureCode: params.failureCode,
        updatedAt: params.now,
      })
      .where(eq(refund.id, locked.id));

    const orderCtx = await getOrderPaymentContext(params.orderId, {
      db: tx,
      clock: params.clock,
    });

    await emitPaymentEvent(tx, {
      type: "refund.failed",
      paymentId: params.paymentId,
      payload: {
        refundId: locked.id,
        orderId: params.orderId,
        unitId: orderCtx?.unitId ?? null,
        amountCents: locked.amountCents,
        failureCode: params.failureCode,
      },
    });

    await recordAudit(tx, {
      actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
      action: "payment.refund_failed",
      entityType: "refund",
      entityId: locked.id,
      unitId: orderCtx?.unitId ?? null,
      payload: {
        paymentId: params.paymentId,
        orderId: params.orderId,
        amountCents: locked.amountCents,
        failureCode: params.failureCode,
      },
    });

    if (orderCtx) {
      await enqueueOrderEmail(
        tx,
        {
          template: "order.refund_failed_alert",
          orderId: orderCtx.id,
          revision: orderCtx.revision,
          dedupeKey: `email:order.refund_failed_alert:${locked.id}:${params.attemptNumber}`,
        },
        params.jobQueue,
      );
    }
  });
}

async function finalizeCompletedRefund(
  db: AppDatabase,
  params: {
    refundId: string;
    providerRefundRef: string;
    now: Date;
    clock: Clock;
    jobQueue?: JobQueue;
  },
): Promise<ProcessRefundResultDto> {
  return db.transaction(async (tx) => {
    const [lockedRefund] = await tx
      .select()
      .from(refund)
      .where(eq(refund.id, params.refundId))
      .for("update");

    if (!lockedRefund) {
      return {
        refundId: params.refundId,
        outcome: "not_found",
        providerRefundRef: null,
      };
    }

    if (lockedRefund.status === "done") {
      return {
        refundId: lockedRefund.id,
        outcome: "already_done",
        providerRefundRef: lockedRefund.providerRef,
      };
    }

    const [lockedPayment] = await tx
      .select()
      .from(payment)
      .where(eq(payment.id, lockedRefund.paymentId))
      .for("update");

    if (!lockedPayment) {
      return {
        refundId: lockedRefund.id,
        outcome: "not_found",
        providerRefundRef: null,
      };
    }

    assertValidRefundTransition(lockedRefund.status, "done");

    await tx
      .update(refund)
      .set({
        status: "done",
        providerRef: params.providerRefundRef,
        failureCode: null,
        updatedAt: params.now,
      })
      .where(eq(refund.id, lockedRefund.id));

    const allPaymentRefunds = await tx
      .select({ amountCents: refund.amountCents, status: refund.status })
      .from(refund)
      .where(eq(refund.paymentId, lockedPayment.id));

    const totalDoneOnPayment = allPaymentRefunds.reduce(
      (sum, r) => (r.status === "done" ? sum + r.amountCents : sum),
      0,
    );

    const targetPaymentStatus = nextPaymentRefundStatus(
      lockedPayment.amountCents,
      totalDoneOnPayment,
    );

    if (
      targetPaymentStatus !== lockedPayment.status &&
      canTransitionPayment(lockedPayment.status, targetPaymentStatus)
    ) {
      assertValidPaymentTransition(lockedPayment.status, targetPaymentStatus);
      await tx
        .update(payment)
        .set({
          status: targetPaymentStatus,
          updatedAt: params.now,
        })
        .where(eq(payment.id, lockedPayment.id));

      await emitPaymentEvent(tx, {
        type: "payment.status_changed",
        paymentId: lockedPayment.id,
        payload: {
          orderId: lockedPayment.orderId,
          provider: lockedPayment.provider,
          fromStatus: lockedPayment.status,
          toStatus: targetPaymentStatus,
          source: "refund",
        },
      });
    }

    // Determine whether ALL paid payments for this order are now fully refunded
    const orderPaidPayments = await tx
      .select({
        id: payment.id,
        status: payment.status,
        amountCents: payment.amountCents,
      })
      .from(payment)
      .where(
        and(
          eq(payment.orderId, lockedPayment.orderId),
          inArray(payment.status, ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"]),
        ),
      );

    const orderRefunds = await tx
      .select({ amountCents: refund.amountCents, status: refund.status })
      .from(refund)
      .where(eq(refund.orderId, lockedPayment.orderId));

    const totalPaidOnOrder = orderPaidPayments.reduce(
      (sum, p) => sum + p.amountCents,
      0,
    );
    const totalDoneOnOrder = orderRefunds.reduce(
      (sum, r) => (r.status === "done" ? sum + r.amountCents : sum),
      0,
    );
    const hasInFlightRefund = orderRefunds.some(
      (r) => r.status === "requested" || r.status === "pending",
    );
    const isFullOrderRefund =
      totalPaidOnOrder > 0 &&
      totalDoneOnOrder >= totalPaidOnOrder &&
      !hasInFlightRefund;

    const orderCtx = await getOrderPaymentContext(lockedPayment.orderId, {
      db: tx,
      clock: params.clock,
    });

    if (orderCtx) {
      const orderRefundRes = await recordOrderRefund(
        PAYMENT_SYSTEM_ACTOR,
        {
          orderId: orderCtx.id,
          amountCents: lockedRefund.amountCents,
          isFullOrderRefund,
        },
        {
          db: tx as unknown as AppDatabase,
          clock: params.clock,
          jobQueue: params.jobQueue,
        },
      );
      if (isErr(orderRefundRes)) {
        logger.warn(
          {
            refundId: lockedRefund.id,
            orderId: orderCtx.id,
            errorCode: orderRefundRes.error.code,
          },
          "recordOrderRefund returned non-fatal error during refund finalization",
        );
      }

      // Send customer `order.refund_done` email ONCE per completed refund (F3b-05 AC-5)
      await enqueueOrderEmail(
        tx,
        {
          template: "order.refund_done",
          orderId: orderCtx.id,
          revision: orderCtx.revision,
          dedupeKey: `email:order.refund_done:${lockedRefund.id}`,
        },
        params.jobQueue,
      );
    }

    await emitPaymentEvent(tx, {
      type: "refund.done",
      paymentId: lockedPayment.id,
      payload: {
        refundId: lockedRefund.id,
        orderId: lockedPayment.orderId,
        unitId: orderCtx?.unitId ?? null,
        amountCents: lockedRefund.amountCents,
        paymentStatus: targetPaymentStatus,
      },
    });

    await recordAudit(tx, {
      actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
      action: "payment.refund_done",
      entityType: "refund",
      entityId: lockedRefund.id,
      unitId: orderCtx?.unitId ?? null,
      payload: {
        paymentId: lockedPayment.id,
        orderId: lockedPayment.orderId,
        amountCents: lockedRefund.amountCents,
        paymentStatus: targetPaymentStatus,
      },
    });

    return {
      refundId: lockedRefund.id,
      outcome: "done",
      providerRefundRef: params.providerRefundRef,
    };
  });
}

/**
 * Processes a `refund` (`payments.process_refund`, F3b-05 AC-4, AC-5, AC-6, AC-8):
 * 1. Idempotent: if already `done` or `failed`, returns without calling the provider.
 * 2. Pre-checks provider state via `getPayment()` and existing `refund.providerRef` BEFORE calling
 *    `provider.refund()` so retries after a crash/timeout never double-refund (AC-4).
 * 3. Calls `provider.refund()` with idempotency key derived strictly from `refund.id`.
 * 4. On definitive failure (non-retriable or exhausted attempts), marks `failed` and alerts manager (AC-8).
 */
export async function processRefund(
  refundId: string,
  deps?: PaymentCommandDeps & { attempt?: number; maxAttempts?: number },
): Promise<Result<ProcessRefundResultDto, PaymentError>> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const attempt = deps?.attempt ?? 1;
  const maxAttempts = deps?.maxAttempts ?? 5;

  const [refundRow] = await db
    .select()
    .from(refund)
    .where(eq(refund.id, refundId))
    .limit(1);

  if (!refundRow) {
    return ok({
      refundId,
      outcome: "not_found",
      providerRefundRef: null,
    });
  }

  if (refundRow.status === "done") {
    return ok({
      refundId: refundRow.id,
      outcome: "already_done",
      providerRefundRef: refundRow.providerRef,
    });
  }

  if (refundRow.status === "failed") {
    return ok({
      refundId: refundRow.id,
      outcome: "already_failed",
      providerRefundRef: refundRow.providerRef,
    });
  }

  const [paymentRow] = await db
    .select()
    .from(payment)
    .where(eq(payment.id, refundRow.paymentId))
    .limit(1);

  if (!paymentRow) {
    return ok({
      refundId: refundRow.id,
      outcome: "not_found",
      providerRefundRef: null,
    });
  }

  const resolved = resolveProviderByName(paymentRow.provider, {
    db,
    clock,
    env: deps?.env,
    providers: deps?.providers,
  });
  if (isErr(resolved)) {
    if (attempt >= maxAttempts) {
      await markRefundFailedDefinitively(db, {
        refundId: refundRow.id,
        paymentId: paymentRow.id,
        orderId: refundRow.orderId,
        failureCode: resolved.error.code,
        attemptNumber: refundRow.attempts + 1,
        now,
        clock,
        jobQueue: deps?.jobQueue,
      });
      return ok({
        refundId: refundRow.id,
        outcome: "failed",
        providerRefundRef: null,
      });
    }
    return resolved;
  }

  const provider = resolved.value;

  // AC-4: Check provider state & existing `refund.providerRef` BEFORE calling `provider.refund()`
  let alreadyRefundedAtProvider = false;
  let existingProviderRefundRef = refundRow.providerRef;

  try {
    const providerSnapshot = await provider.getPayment(paymentRow.providerRef);
    if (
      existingProviderRefundRef !== null ||
      providerSnapshot.status === "REFUNDED"
    ) {
      alreadyRefundedAtProvider = true;
      existingProviderRefundRef =
        existingProviderRefundRef ??
        `provider_confirmed:${paymentRow.providerRef}`;
    }
  } catch (error) {
    const isRetriable =
      !(
        error &&
        typeof error === "object" &&
        "retriable" in error &&
        (error as { retriable?: unknown }).retriable === false
      );
    if (!isRetriable || attempt >= maxAttempts) {
      await markRefundFailedDefinitively(db, {
        refundId: refundRow.id,
        paymentId: paymentRow.id,
        orderId: refundRow.orderId,
        failureCode: sanitizeFailureCode(error),
        attemptNumber: refundRow.attempts + 1,
        now,
        clock,
        jobQueue: deps?.jobQueue,
      });
      return ok({
        refundId: refundRow.id,
        outcome: "failed",
        providerRefundRef: null,
      });
    }
    throw error;
  }

  if (alreadyRefundedAtProvider && existingProviderRefundRef) {
    const finalized = await finalizeCompletedRefund(db, {
      refundId: refundRow.id,
      providerRefundRef: existingProviderRefundRef,
      now,
      clock,
      jobQueue: deps?.jobQueue,
    });
    return ok(finalized);
  }

  // Transition requested -> pending & increment attempts before calling provider.refund()
  const attemptRecorded = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(refund)
      .where(eq(refund.id, refundRow.id))
      .for("update");
    if (!locked || locked.status === "done" || locked.status === "failed") {
      return null;
    }

    const nextAttempts = locked.attempts + 1;
    if (locked.status === "requested") {
      assertValidRefundTransition("requested", "pending");
    }

    await tx
      .update(refund)
      .set({
        status: "pending",
        attempts: nextAttempts,
        updatedAt: now,
      })
      .where(eq(refund.id, locked.id));

    return { attempts: nextAttempts };
  });

  if (!attemptRecorded) {
    const [fresh] = await db
      .select()
      .from(refund)
      .where(eq(refund.id, refundRow.id))
      .limit(1);
    return ok({
      refundId: refundRow.id,
      outcome: fresh?.status === "done" ? "already_done" : "already_failed",
      providerRefundRef: fresh?.providerRef ?? null,
    });
  }

  const refundIdempotencyKey = `refund:${refundRow.id}`;
  let providerResult;
  try {
    providerResult = await provider.refund({
      providerRef: paymentRow.providerRef,
      amountCents: refundRow.amountCents,
      idempotencyKey: refundIdempotencyKey,
      reason: refundRow.reason,
    });
  } catch (error) {
    const isRetriable =
      !(
        error &&
        typeof error === "object" &&
        "retriable" in error &&
        (error as { retriable?: unknown }).retriable === false
      );
    const failureCode = sanitizeFailureCode(error);
    logger.warn(
      {
        refundId: refundRow.id,
        paymentId: paymentRow.id,
        provider: paymentRow.provider,
        attempt,
        maxAttempts,
        errorCode: failureCode,
      },
      "Provider refund call failed",
    );

    if (!isRetriable || attempt >= maxAttempts) {
      await markRefundFailedDefinitively(db, {
        refundId: refundRow.id,
        paymentId: paymentRow.id,
        orderId: refundRow.orderId,
        failureCode,
        attemptNumber: attemptRecorded.attempts,
        now,
        clock,
        jobQueue: deps?.jobQueue,
      });
      return ok({
        refundId: refundRow.id,
        outcome: "failed",
        providerRefundRef: null,
      });
    }

    throw error;
  }

  if (providerResult.status === "failed") {
    await markRefundFailedDefinitively(db, {
      refundId: refundRow.id,
      paymentId: paymentRow.id,
      orderId: refundRow.orderId,
      failureCode: "PROVIDER_REFUND_FAILED",
      attemptNumber: attemptRecorded.attempts,
      now,
      clock,
      jobQueue: deps?.jobQueue,
    });
    return ok({
      refundId: refundRow.id,
      outcome: "failed",
      providerRefundRef: providerResult.providerRefundRef,
    });
  }

  if (providerResult.status === "pending") {
    await db
      .update(refund)
      .set({
        providerRef: providerResult.providerRefundRef,
        updatedAt: now,
      })
      .where(eq(refund.id, refundRow.id));

    if (attempt >= maxAttempts) {
      await markRefundFailedDefinitively(db, {
        refundId: refundRow.id,
        paymentId: paymentRow.id,
        orderId: refundRow.orderId,
        failureCode: "REFUND_PENDING_TIMEOUT",
        attemptNumber: attemptRecorded.attempts,
        now,
        clock,
        jobQueue: deps?.jobQueue,
      });
      return ok({
        refundId: refundRow.id,
        outcome: "failed",
        providerRefundRef: providerResult.providerRefundRef,
      });
    }

    throw new Error("REFUND_PENDING_RETRY");
  }

  const finalized = await finalizeCompletedRefund(db, {
    refundId: refundRow.id,
    providerRefundRef: providerResult.providerRefundRef,
    now,
    clock,
    jobQueue: deps?.jobQueue,
  });

  return ok(finalized);
}
