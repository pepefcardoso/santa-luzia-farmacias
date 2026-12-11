import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { logger } from "@/lib/logger";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { defaultJobQueue } from "@/modules/jobs/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { markPaid } from "@/modules/orders/commands";
import { getOrderPaymentContext } from "@/modules/orders/queries";
import { assertNoPaymentSensitiveData, computeReconcileBackoffMs, DEFAULT_RECONCILE_MIN_AGE_MS, paymentEventMinimalPayloadSchema, paymentProviderNameSchema, PROCESS_PAYMENT_EVENT_JOB_NAME, processPaymentEventJobPayloadSchema, type ExpirePixPaymentsResultDto, type HandleProviderEventResultDto, type PaymentError, type ProcessPaymentEventResultDto, type ReconcilePaymentsResultDto } from "../dto";
import { emitPaymentEvent } from "../events";
import { getPaymentActorAuditMeta, PAYMENT_SYSTEM_ACTOR } from "../policies";
import type { ProviderPaymentSnapshot, WebhookHeaders } from "../provider";
import { resolveProviderByName } from "../providers/registry";
import { sanitizeFailureCode } from "../refund-helpers";
import { payment, paymentEvent, refund, type PaymentRow } from "../schema";
import { assertValidPaymentTransition, canTransitionPayment, isTerminalPaymentStatus } from "../state-machine";
import { type PaymentCommandDeps, registeredProcessEventQueues, ensureProcessEventSchemaRegistered, createDivergenceRefundAndAlert } from "./shared";

/**
 * Registers the `payments.process_event` handler on a `JobQueue` (wired in `app/_composition/jobs.ts`).
 */
export function registerPaymentProcessEventHandler(
  queue: JobQueue = defaultJobQueue,
  deps?: Omit<PaymentCommandDeps, "jobQueue">,
): void {
  registeredProcessEventQueues.add(queue);
  queue.registerHandler(
    PROCESS_PAYMENT_EVENT_JOB_NAME,
    processPaymentEventJobPayloadSchema,
    async (data, ctx) => {
      const res = await processEvent(data.paymentEventId, {
        ...deps,
        clock: deps?.clock ?? ctx.clock,
        jobQueue: queue,
      });
      if (isErr(res)) {
        throw new Error(res.error.code);
      }
    },
    { timeoutMs: 60_000 },
  );
}

/**
 * Handles an incoming raw provider webhook (F3b-01 AC-4, AC-5, AC-10).
 * 1. Verifies authenticity BEFORE parsing JSON or touching the database (401 on failure).
 * 2. Extracts and validates ONLY the minimal domain payload (no PAN/CVV/token/secret).
 * 3. Persists to `payment_event` with `UNIQUE (provider, event_id)` and enqueues `payments.process_event`.
 */
export async function handleProviderEvent(
  providerNameRaw: string,
  rawBody: string,
  headers: WebhookHeaders,
  deps?: PaymentCommandDeps,
): Promise<Result<HandleProviderEventResultDto, PaymentError>> {
  const parsedProvider = paymentProviderNameSchema.safeParse(providerNameRaw);
  if (!parsedProvider.success) {
    return err({
      code: "UnknownProvider",
      message: "Provedor de pagamento desconhecido.",
      httpStatus: 400,
    });
  }

  const providerName = parsedProvider.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const queue = deps?.jobQueue ?? defaultJobQueue;

  const resolved = resolveProviderByName(providerName, {
    db,
    clock,
    env: deps?.env,
    providers: deps?.providers,
  });
  if (isErr(resolved)) {
    return err({
      ...resolved.error,
      httpStatus: resolved.error.code === "UnknownProvider" ? 400 : 404,
    });
  }
  const provider = resolved.value;

  // AC-5: verify signature on raw body BEFORE parsing or persisting
  const authentic = await provider.verifyWebhook(rawBody, headers);
  if (!authentic) {
    logger.warn(
      { provider: providerName },
      "Rejected payment webhook with invalid signature",
    );
    return err({
      code: "InvalidSignature",
      message: "Assinatura do webhook inválida.",
      httpStatus: 401,
    });
  }

  let minimalPayload;
  try {
    const rawParsed = provider.parseWebhook(rawBody);
    minimalPayload = paymentEventMinimalPayloadSchema.parse(rawParsed);
    assertNoPaymentSensitiveData(minimalPayload);
  } catch {
    return err({
      code: "InvalidPayload",
      message: "Payload do webhook inválido.",
      httpStatus: 400,
    });
  }

  // F3b-04 AC-2: Cielo notifications are unauthenticated hints. Ignore unknown PaymentIds
  // silently (200) WITHOUT inserting into `payment_event` or enqueuing a job.
  if (providerName === "cielo") {
    const [knownPayment] = await db
      .select({ id: payment.id })
      .from(payment)
      .where(
        and(
          eq(payment.provider, "cielo"),
          eq(payment.providerRef, minimalPayload.providerRef),
        ),
      )
      .limit(1);

    if (!knownPayment) {
      return ok({
        accepted: true,
        duplicate: false,
        paymentEventId: null,
      });
    }
  }

  ensureProcessEventSchemaRegistered(queue);

  const inserted = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(paymentEvent)
      .values({
        provider: providerName,
        eventId: minimalPayload.eventId,
        payload: minimalPayload,
        receivedAt: now,
      })
      .onConflictDoNothing({
        target: [paymentEvent.provider, paymentEvent.eventId],
      })
      .returning({ id: paymentEvent.id });

    const row = rows[0];
    if (!row) {
      return null;
    }

    await queue.enqueue(
      tx,
      PROCESS_PAYMENT_EVENT_JOB_NAME,
      { paymentEventId: row.id },
      {
        dedupeKey: `${PROCESS_PAYMENT_EVENT_JOB_NAME}:${row.id}`,
        maxAttempts: 6,
        runAt: now,
      },
    );

    return row;
  });

  if (!inserted) {
    return ok({
      accepted: true,
      duplicate: true,
      paymentEventId: null,
    });
  }

  return ok({
    accepted: true,
    duplicate: false,
    paymentEventId: inserted.id,
  });
}

type SnapshotApplyOutcome =
  | "unchanged"
  | "terminal_ignored"
  | "invalid_transition_ignored"
  | "updated"
  | "paid"
  | "needs_review"
  | "refund_requested";

interface SnapshotApplyResult {
  outcome: SnapshotApplyOutcome;
  paymentId: string;
  previousStatus: PaymentRow["status"];
  currentStatus: PaymentRow["status"];
  refundId: string | null;
}

/**
 * Single authoritative payment state transition path (F3b-01 & F3b-05).
 * Shared by `processEvent` (webhook), `runReconcilePaymentsJob` (5m), and
 * `runExpirePixPaymentsJob` (1m) — guarantees identical state machine, divergence,
 * late-payment refund, and `orders.markPaid` rules everywhere.
 */
async function applyProviderPaymentSnapshot(
  tx: DbExecutor,
  currentPayment: PaymentRow,
  snapshot: ProviderPaymentSnapshot,
  params: {
    now: Date;
    clock: Clock;
    jobQueue?: JobQueue;
    source: "webhook" | "reconcile" | "expire_pix";
    paymentEventId?: string;
  },
): Promise<SnapshotApplyResult> {
  const { now, clock, jobQueue, source, paymentEventId } = params;
  const previousStatus = currentPayment.status;

  if (isTerminalPaymentStatus(previousStatus)) {
    // F3b-02 AC-4: late PAID confirmation on an EXPIRED/CANCELLED payment when the order
    // is already PAID (e.g. by another Pix), EXPIRED, or CANCELLED MUST NOT mutate the
    // terminal payment status, and MUST create a `refund` (`requested`) + manager alert.
    if (
      (previousStatus === "EXPIRED" || previousStatus === "CANCELLED") &&
      snapshot.status === "PAID"
    ) {
      const orderCtx = await getOrderPaymentContext(currentPayment.orderId, {
        db: tx,
        clock,
      });
      if (orderCtx && orderCtx.status !== "AWAITING_PAYMENT") {
        const [existingRefund] = await tx
          .select({ id: refund.id })
          .from(refund)
          .where(eq(refund.paymentId, currentPayment.id))
          .limit(1);

        if (!existingRefund) {
          const refundId = await createDivergenceRefundAndAlert(tx, {
            paymentRow: currentPayment,
            orderId: orderCtx.id,
            orderUnitId: orderCtx.unitId,
            orderRevision: orderCtx.revision,
            orderStatus: orderCtx.status,
            paidAmountCents: snapshot.amountCents,
            now,
            jobQueue,
          });

          return {
            outcome: "refund_requested",
            paymentId: currentPayment.id,
            previousStatus,
            currentStatus: previousStatus,
            refundId,
          };
        }
      }
    }

    return {
      outcome: "terminal_ignored",
      paymentId: currentPayment.id,
      previousStatus,
      currentStatus: previousStatus,
      refundId: null,
    };
  }

  if (snapshot.status === previousStatus) {
    if (
      currentPayment.reconcileAttempts > 0 ||
      currentPayment.reconcileNextAttemptAt !== null
    ) {
      await tx
        .update(payment)
        .set({
          reconcileAttempts: 0,
          reconcileNextAttemptAt: null,
        })
        .where(eq(payment.id, currentPayment.id));
    }
    return {
      outcome: "unchanged",
      paymentId: currentPayment.id,
      previousStatus,
      currentStatus: previousStatus,
      refundId: null,
    };
  }

  if (!canTransitionPayment(previousStatus, snapshot.status)) {
    logger.warn(
      {
        source,
        paymentEventId,
        paymentId: currentPayment.id,
        fromStatus: previousStatus,
        toStatus: snapshot.status,
      },
      "Ignoring out-of-order payment status transition",
    );
    return {
      outcome: "invalid_transition_ignored",
      paymentId: currentPayment.id,
      previousStatus,
      currentStatus: previousStatus,
      refundId: null,
    };
  }

  assertValidPaymentTransition(previousStatus, snapshot.status);

  const paidAt =
    snapshot.status === "PAID"
      ? (snapshot.paidAt ?? now)
      : currentPayment.paidAt;

  const [updatedPayment] = await tx
    .update(payment)
    .set({
      status: snapshot.status,
      paidAt,
      failureCode: snapshot.failureCode ?? currentPayment.failureCode,
      reconcileAttempts: 0,
      reconcileNextAttemptAt: null,
      updatedAt: now,
    })
    .where(eq(payment.id, currentPayment.id))
    .returning();

  const effectivePayment = updatedPayment ?? currentPayment;

  await emitPaymentEvent(tx, {
    type: "payment.status_changed",
    paymentId: currentPayment.id,
    payload: {
      orderId: currentPayment.orderId,
      provider: currentPayment.provider,
      fromStatus: previousStatus,
      toStatus: snapshot.status,
      source,
    },
  });

  if (source === "reconcile") {
    await emitPaymentEvent(tx, {
      type: "payment.reconciled",
      paymentId: currentPayment.id,
      payload: {
        orderId: currentPayment.orderId,
        provider: currentPayment.provider,
        fromStatus: previousStatus,
        toStatus: snapshot.status,
      },
    });
  }

  if (snapshot.status === "PAID") {
    const orderCtx = await getOrderPaymentContext(currentPayment.orderId, {
      db: tx,
      clock,
    });

    if (!orderCtx) {
      return {
        outcome: "updated",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: snapshot.status,
        refundId: null,
      };
    }

    // F3b-01 AC-7: Amount mismatch -> DO NOT transition order; mark needs_review + alert manager
    if (snapshot.amountCents !== orderCtx.totalCents) {
      await tx
        .update(payment)
        .set({
          needsReview: true,
          reviewReason: "amount_mismatch",
          updatedAt: now,
        })
        .where(eq(payment.id, currentPayment.id));

      await emitPaymentEvent(tx, {
        type: "payment.needs_review",
        paymentId: currentPayment.id,
        payload: {
          orderId: orderCtx.id,
          unitId: orderCtx.unitId,
          expectedCents: orderCtx.totalCents,
          paidCents: snapshot.amountCents,
          reason: "amount_mismatch",
        },
      });

      await recordAudit(tx, {
        actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
        action: "payment.needs_review",
        entityType: "payment",
        entityId: currentPayment.id,
        unitId: orderCtx.unitId,
        payload: {
          orderId: orderCtx.id,
          expectedCents: orderCtx.totalCents,
          paidCents: snapshot.amountCents,
          reason: "amount_mismatch",
        },
      });

      await enqueueOrderEmail(
        tx,
        {
          template: "order.payment_divergence_alert",
          orderId: orderCtx.id,
          revision: orderCtx.revision,
          dedupeKey: `email:order.payment_divergence_alert:${currentPayment.id}`,
        },
        jobQueue,
      );

      return {
        outcome: "needs_review",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: snapshot.status,
        refundId: null,
      };
    }

    // F3b-01 AC-8: Confirmed payment for order already PAID / EXPIRED / CANCELLED (not AWAITING_PAYMENT)
    if (orderCtx.status !== "AWAITING_PAYMENT") {
      const refundId = await createDivergenceRefundAndAlert(tx, {
        paymentRow: effectivePayment,
        orderId: orderCtx.id,
        orderUnitId: orderCtx.unitId,
        orderRevision: orderCtx.revision,
        orderStatus: orderCtx.status,
        paidAmountCents: snapshot.amountCents,
        now,
        jobQueue,
      });

      return {
        outcome: "refund_requested",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: snapshot.status,
        refundId,
      };
    }

    // Happy path: transition order ONLY via orders.markPaid with expectedStatus
    const paidOrderRes = await markPaid(PAYMENT_SYSTEM_ACTOR, orderCtx.id, {
      db: tx as unknown as AppDatabase,
      clock,
      expectedStatus: "AWAITING_PAYMENT",
      jobQueue,
    });

    if (isErr(paidOrderRes)) {
      const refreshedOrder = await getOrderPaymentContext(orderCtx.id, {
        db: tx,
        clock,
      });
      const refundId = await createDivergenceRefundAndAlert(tx, {
        paymentRow: effectivePayment,
        orderId: orderCtx.id,
        orderUnitId: orderCtx.unitId,
        orderRevision: refreshedOrder?.revision ?? orderCtx.revision,
        orderStatus: refreshedOrder?.status ?? "UNKNOWN",
        paidAmountCents: snapshot.amountCents,
        now,
        jobQueue,
      });

      return {
        outcome: "refund_requested",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: snapshot.status,
        refundId,
      };
    }

    await emitPaymentEvent(tx, {
      type: "payment.paid",
      paymentId: currentPayment.id,
      payload: {
        orderId: orderCtx.id,
        unitId: orderCtx.unitId,
        provider: currentPayment.provider,
        amountCents: snapshot.amountCents,
        source,
      },
    });

    await recordAudit(tx, {
      actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
      action: "payment.paid",
      entityType: "payment",
      entityId: currentPayment.id,
      unitId: orderCtx.unitId,
      payload: {
        orderId: orderCtx.id,
        provider: currentPayment.provider,
        amountCents: snapshot.amountCents,
        source,
      },
    });

    return {
      outcome: "paid",
      paymentId: currentPayment.id,
      previousStatus,
      currentStatus: snapshot.status,
      refundId: null,
    };
  }

  return {
    outcome: "updated",
    paymentId: currentPayment.id,
    previousStatus,
    currentStatus: snapshot.status,
    refundId: null,
  };
}

/**
 * Processes a persisted `payment_event` asynchronously (F3b-01 AC-4, AC-6, AC-7, AC-8).
 * - Confirms authoritative status via `provider.getPayment` BEFORE changing any state (AC-6).
 * - Delegates state transition to `applyProviderPaymentSnapshot` (single shared path).
 */
export async function processEvent(
  paymentEventId: string,
  deps?: PaymentCommandDeps,
): Promise<Result<ProcessPaymentEventResultDto, PaymentError>> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const [eventRow] = await db
    .select()
    .from(paymentEvent)
    .where(eq(paymentEvent.id, paymentEventId))
    .limit(1);

  if (!eventRow) {
    return ok({
      paymentEventId,
      outcome: "not_found",
      paymentId: null,
      previousStatus: null,
      currentStatus: null,
      refundId: null,
    });
  }

  if (eventRow.processedAt !== null) {
    return ok({
      paymentEventId,
      outcome: "already_processed",
      paymentId: null,
      previousStatus: null,
      currentStatus: null,
      refundId: null,
    });
  }

  const resolved = resolveProviderByName(eventRow.provider, {
    db,
    clock,
    env: deps?.env,
    providers: deps?.providers,
  });
  if (isErr(resolved)) {
    return resolved;
  }
  const provider = resolved.value;

  // AC-6: webhook is only a trigger; always confirm authoritative state with getPayment()
  const snapshot = await provider.getPayment(eventRow.payload.providerRef);

  return db.transaction(async (tx) => {
    const lockedEvents = await tx
      .select()
      .from(paymentEvent)
      .where(eq(paymentEvent.id, paymentEventId))
      .for("update");
    const lockedEvent = lockedEvents[0];

    if (!lockedEvent) {
      return ok({
        paymentEventId,
        outcome: "not_found",
        paymentId: null,
        previousStatus: null,
        currentStatus: null,
        refundId: null,
      });
    }

    if (lockedEvent.processedAt !== null) {
      return ok({
        paymentEventId,
        outcome: "already_processed",
        paymentId: null,
        previousStatus: null,
        currentStatus: null,
        refundId: null,
      });
    }

    const lockedPayments = await tx
      .select()
      .from(payment)
      .where(
        and(
          eq(payment.provider, lockedEvent.provider),
          eq(payment.providerRef, lockedEvent.payload.providerRef),
        ),
      )
      .for("update");
    const currentPayment = lockedPayments[0];

    if (!currentPayment) {
      logger.warn(
        {
          paymentEventId,
          provider: lockedEvent.provider,
        },
        "Payment event references unknown provider_ref",
      );
      await tx
        .update(paymentEvent)
        .set({ processedAt: now })
        .where(eq(paymentEvent.id, lockedEvent.id));

      return ok({
        paymentEventId,
        outcome: "payment_not_found",
        paymentId: null,
        previousStatus: null,
        currentStatus: null,
        refundId: null,
      });
    }

    const applied = await applyProviderPaymentSnapshot(
      tx,
      currentPayment,
      snapshot,
      {
        now,
        clock,
        jobQueue: deps?.jobQueue,
        source: "webhook",
        paymentEventId,
      },
    );

    await tx
      .update(paymentEvent)
      .set({ processedAt: now })
      .where(eq(paymentEvent.id, lockedEvent.id));

    return ok({
      paymentEventId,
      ...applied,
    });
  });
}

/**
 * Scheduled job `payments.expire_pix` (ADR-004, F3b-01, evolved in F3b-05 AC-2):
 * For `PENDING` Pix payments past `pix_expires_at`:
 * 1. Confirms ONCE with `provider.getPayment()` before expiring.
 * 2. If provider reports `PAID` (or another state), processes via `applyProviderPaymentSnapshot`
 *    and NEVER marks `EXPIRED` (AC-2 race condition guard).
 * 3. Only if provider still reports `PENDING`, transitions to `EXPIRED`.
 * Bounded batch, isolated error handling per payment, `FOR UPDATE SKIP LOCKED`, injectable clock.
 */
export async function runExpirePixPaymentsJob(
  deps?: PaymentCommandDeps,
): Promise<ExpirePixPaymentsResultDto> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const batchSize = deps?.batchSize ?? 50;

  const candidates = await db
    .select()
    .from(payment)
    .where(
      and(
        eq(payment.method, "pix"),
        eq(payment.status, "PENDING"),
        isNotNull(payment.pixExpiresAt),
        lte(payment.pixExpiresAt, now),
      ),
    )
    .orderBy(sql`${payment.pixExpiresAt} ASC`)
    .limit(batchSize);

  const expiredIds: string[] = [];
  let paidCount = 0;
  let updatedCount = 0;
  let errorCount = 0;

  for (const candidate of candidates) {
    try {
      const resolved = resolveProviderByName(candidate.provider, {
        db,
        clock,
        env: deps?.env,
        providers: deps?.providers,
      });
      if (isErr(resolved)) {
        errorCount += 1;
        logger.warn(
          {
            paymentId: candidate.id,
            provider: candidate.provider,
            errorCode: resolved.error.code,
          },
          "Skipping Pix expiration: provider unavailable",
        );
        continue;
      }

      // AC-2: ALWAYS check provider ONCE before marking EXPIRED
      const snapshot = await resolved.value.getPayment(candidate.providerRef);

      const outcome = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(payment)
          .where(eq(payment.id, candidate.id))
          .for("update", { skipLocked: true });

        if (!locked || locked.status !== "PENDING") {
          return "skipped" as const;
        }

        if (snapshot.status !== "PENDING") {
          const applied = await applyProviderPaymentSnapshot(
            tx,
            locked,
            snapshot,
            {
              now,
              clock,
              jobQueue: deps?.jobQueue,
              source: "expire_pix",
            },
          );
          return applied.outcome === "paid"
            ? ("paid" as const)
            : ("updated" as const);
        }

        assertValidPaymentTransition(locked.status, "EXPIRED");

        await tx
          .update(payment)
          .set({
            status: "EXPIRED",
            updatedAt: now,
          })
          .where(eq(payment.id, locked.id));

        await emitPaymentEvent(tx, {
          type: "payment.expired",
          paymentId: locked.id,
          payload: {
            orderId: locked.orderId,
            provider: locked.provider,
            method: locked.method,
          },
        });

        await recordAudit(tx, {
          actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
          action: "payment.expired",
          entityType: "payment",
          entityId: locked.id,
          payload: {
            orderId: locked.orderId,
            provider: locked.provider,
          },
        });

        return "expired" as const;
      });

      if (outcome === "expired") {
        expiredIds.push(candidate.id);
      } else if (outcome === "paid") {
        paidCount += 1;
        updatedCount += 1;
      } else if (outcome === "updated") {
        updatedCount += 1;
      }
    } catch (error) {
      errorCount += 1;
      logger.warn(
        {
          paymentId: candidate.id,
          provider: candidate.provider,
          errorCode: sanitizeFailureCode(error),
        },
        "Failed to verify Pix status before expiration; will retry on next run",
      );
    }
  }

  return {
    expiredCount: expiredIds.length,
    paidCount,
    updatedCount,
    errorCount,
    paymentIds: expiredIds,
  };
}

/**
 * Scheduled job `payments.reconcile` (every 5 min, F3b-05 AC-1):
 * Queries `PENDING` / `IN_REVIEW` payments with `updated_at <= now - 2 min` (respecting backoff)
 * via `provider.getPayment()` and applies changes through `applyProviderPaymentSnapshot`.
 * Bounded batch, isolated errors with exponential backoff, `FOR UPDATE SKIP LOCKED`, injectable clock.
 */
export async function runReconcilePaymentsJob(
  deps?: PaymentCommandDeps & { minAgeMs?: number },
): Promise<ReconcilePaymentsResultDto> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const batchSize = deps?.batchSize ?? 50;
  const minAgeMs = deps?.minAgeMs ?? DEFAULT_RECONCILE_MIN_AGE_MS;
  const cutoff = new Date(now.getTime() - minAgeMs);

  const candidates = await db
    .select()
    .from(payment)
    .where(
      and(
        inArray(payment.status, ["PENDING", "IN_REVIEW"]),
        lte(payment.updatedAt, cutoff),
        or(
          isNull(payment.reconcileNextAttemptAt),
          lte(payment.reconcileNextAttemptAt, now),
        ),
      ),
    )
    .orderBy(asc(payment.updatedAt))
    .limit(batchSize);

  let checkedCount = 0;
  let updatedCount = 0;
  let paidCount = 0;
  let errorCount = 0;

  for (const candidate of candidates) {
    checkedCount += 1;
    try {
      const resolved = resolveProviderByName(candidate.provider, {
        db,
        clock,
        env: deps?.env,
        providers: deps?.providers,
      });
      if (isErr(resolved)) {
        throw new Error(resolved.error.code);
      }

      const snapshot = await resolved.value.getPayment(candidate.providerRef);

      const applied = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(payment)
          .where(eq(payment.id, candidate.id))
          .for("update", { skipLocked: true });

        if (
          !locked ||
          (locked.status !== "PENDING" && locked.status !== "IN_REVIEW")
        ) {
          return null;
        }

        return applyProviderPaymentSnapshot(tx, locked, snapshot, {
          now,
          clock,
          jobQueue: deps?.jobQueue,
          source: "reconcile",
        });
      });

      if (applied) {
        if (applied.outcome === "paid") {
          paidCount += 1;
          updatedCount += 1;
        } else if (
          applied.outcome === "updated" ||
          applied.outcome === "needs_review" ||
          applied.outcome === "refund_requested"
        ) {
          updatedCount += 1;
        }
      }
    } catch (error) {
      errorCount += 1;
      const errorCode = sanitizeFailureCode(error);
      await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(payment)
          .where(eq(payment.id, candidate.id))
          .for("update", { skipLocked: true });
        if (!locked) return;
        const nextAttempts = locked.reconcileAttempts + 1;
        const backoffMs = computeReconcileBackoffMs(nextAttempts);
        await tx
          .update(payment)
          .set({
            reconcileAttempts: nextAttempts,
            reconcileNextAttemptAt: new Date(now.getTime() + backoffMs),
          })
          .where(eq(payment.id, locked.id));
      });

      logger.warn(
        {
          paymentId: candidate.id,
          provider: candidate.provider,
          errorCode,
        },
        "Payment reconciliation check failed; scheduled backoff",
      );
    }
  }

  return {
    checkedCount,
    updatedCount,
    paidCount,
    errorCount,
  };
}
