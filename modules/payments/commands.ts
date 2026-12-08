import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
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
import { markPaid, recordOrderRefund } from "@/modules/orders/commands";
import { getOrderPaymentContext } from "@/modules/orders/queries";
import { getSetting } from "@/modules/settings/queries";
import {
  assertNoPaymentSensitiveData,
  CARD_DECLINED_GENERIC_MESSAGE,
  CARD_LOCKOUT_WINDOW_MS,
  CARD_MAX_FAILED_ATTEMPTS,
  computeEffectivePixExpiresAt,
  computeReconcileBackoffMs,
  computeRefundableBalanceCents,
  createPixPaymentInputSchema,
  DEFAULT_RECONCILE_MIN_AGE_MS,
  isValidInstallmentCount,
  paymentEventMinimalPayloadSchema,
  paymentProviderNameSchema,
  PROCESS_PAYMENT_EVENT_JOB_NAME,
  PROCESS_REFUND_JOB_NAME,
  processPaymentEventJobPayloadSchema,
  processRefundJobPayloadSchema,
  requestRefundInputSchema,
  retryRefundInputSchema,
  startCardPaymentInputSchema,
  type CreatePixPaymentInput,
  type ExpirePixPaymentsResultDto,
  type HandleProviderEventResultDto,
  type PaymentDto,
  type PaymentError,
  type PaymentProviderName,
  type ProcessPaymentEventResultDto,
  type ProcessRefundResultDto,
  type ReconcilePaymentsResultDto,
  type RefundDto,
  type RequestRefundInput,
  type RetryRefundInput,
  type StartCardPaymentInput,
  type StartCardPaymentResultDto,
} from "./dto";
import { emitPaymentEvent } from "./events";
import {
  authorizeOrderPaymentAccess,
  authorizeStaffPaymentAction,
  getPaymentActorAuditMeta,
  PAYMENT_SYSTEM_ACTOR,
  type PaymentActor,
} from "./policies";
import type {
  PaymentProvider,
  ProviderPaymentSnapshot,
  WebhookHeaders,
} from "./provider";
import {
  resolveProviderByName,
  resolveProviderForMethod,
} from "./providers/registry";
import { sanitizeFailureCode } from "./refund-helpers";
import {
  payment,
  paymentEvent,
  refund,
  type PaymentRow,
  type RefundRow,
} from "./schema";
import {
  assertValidPaymentTransition,
  assertValidRefundTransition,
  canTransitionPayment,
  isTerminalPaymentStatus,
  nextPaymentRefundStatus,
} from "./state-machine";

export interface PaymentCommandDeps {
  db?: AppDatabase;
  clock?: Clock;
  jobQueue?: JobQueue;
  env?: Record<string, string | undefined>;
  providers?: Partial<Record<PaymentProviderName, PaymentProvider>>;
  /** True when caller already verified an order-access `pay` cookie (F3b-02). */
  allowAccessLink?: boolean;
  batchSize?: number;
}

function mapPayment(row: PaymentRow): PaymentDto {
  return {
    id: row.id,
    orderId: row.orderId,
    provider: row.provider,
    method: row.method,
    status: row.status,
    amountCents: row.amountCents,
    installments: row.installments,
    providerRef: row.providerRef,
    pixEmv: row.pixEmv,
    pixExpiresAt: row.pixExpiresAt ? row.pixExpiresAt.toISOString() : null,
    failureCode: row.failureCode,
    needsReview: row.needsReview,
    reviewReason: row.reviewReason,
    idempotencyKey: row.idempotencyKey,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapRefund(row: RefundRow): RefundDto {
  return {
    id: row.id,
    paymentId: row.paymentId,
    orderId: row.orderId,
    amountCents: row.amountCents,
    status: row.status,
    providerRef: row.providerRef,
    idempotencyKey: row.idempotencyKey,
    failureCode: row.failureCode,
    attempts: row.attempts,
    reason: row.reason,
    requestedBy: row.requestedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function extractPgConstraint(error: unknown): {
  code?: string;
  constraint?: string;
} {
  if (!error || typeof error !== "object") return {};
  const obj = error as Record<string, unknown>;
  const cause =
    obj.cause && typeof obj.cause === "object"
      ? (obj.cause as Record<string, unknown>)
      : null;
  const code =
    typeof obj.code === "string"
      ? obj.code
      : typeof cause?.code === "string"
        ? cause.code
        : undefined;
  const constraint =
    typeof obj.constraint === "string"
      ? obj.constraint
      : typeof cause?.constraint === "string"
        ? cause.constraint
        : undefined;
  return { code, constraint };
}

const registeredProcessEventQueues = new WeakSet<JobQueue>();
const registeredProcessRefundQueues = new WeakSet<JobQueue>();

function ensureProcessEventSchemaRegistered(queue: JobQueue): void {
  if (registeredProcessEventQueues.has(queue)) return;
  queue.registerHandler(
    PROCESS_PAYMENT_EVENT_JOB_NAME,
    processPaymentEventJobPayloadSchema,
    async () => {
      throw new Error("PAYMENT_PROCESS_EVENT_HANDLER_NOT_WIRED");
    },
    { timeoutMs: 60_000 },
  );
  registeredProcessEventQueues.add(queue);
}

function ensureProcessRefundSchemaRegistered(queue: JobQueue): void {
  if (registeredProcessRefundQueues.has(queue)) return;
  queue.registerHandler(
    PROCESS_REFUND_JOB_NAME,
    processRefundJobPayloadSchema,
    async () => {
      throw new Error("PAYMENT_PROCESS_REFUND_HANDLER_NOT_WIRED");
    },
    { timeoutMs: 60_000 },
  );
  registeredProcessRefundQueues.add(queue);
}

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

async function createDivergenceRefundAndAlert(
  tx: DbExecutor,
  params: {
    paymentRow: PaymentRow;
    orderId: string;
    orderUnitId: string;
    orderRevision: number;
    orderStatus: string;
    paidAmountCents: number;
    now: Date;
    jobQueue?: JobQueue;
  },
): Promise<string> {
  const reviewReason = `order_${params.orderStatus.toLowerCase()}`;

  const [refundRow] = await tx
    .insert(refund)
    .values({
      paymentId: params.paymentRow.id,
      orderId: params.orderId,
      amountCents: params.paidAmountCents,
      status: "requested",
      idempotencyKey: `refund:divergence:${params.paymentRow.id}`,
      reason: `payment_confirmed_for_${reviewReason}`,
      requestedBy: PAYMENT_SYSTEM_ACTOR.id,
      createdAt: params.now,
      updatedAt: params.now,
    })
    .returning();

  if (!refundRow) {
    throw new Error("Failed to insert refund row");
  }

  await tx
    .update(payment)
    .set({
      needsReview: true,
      reviewReason,
      updatedAt: params.now,
    })
    .where(eq(payment.id, params.paymentRow.id));

  await emitPaymentEvent(tx, {
    type: "refund.requested",
    paymentId: params.paymentRow.id,
    payload: {
      refundId: refundRow.id,
      orderId: params.orderId,
      unitId: params.orderUnitId,
      amountCents: refundRow.amountCents,
      reason: reviewReason,
    },
  });

  await emitPaymentEvent(tx, {
    type: "payment.needs_review",
    paymentId: params.paymentRow.id,
    payload: {
      orderId: params.orderId,
      unitId: params.orderUnitId,
      reason: reviewReason,
    },
  });

  await recordAudit(tx, {
    actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
    action: "payment.refund_requested",
    entityType: "refund",
    entityId: refundRow.id,
    unitId: params.orderUnitId,
    payload: {
      paymentId: params.paymentRow.id,
      orderId: params.orderId,
      amountCents: refundRow.amountCents,
      reason: reviewReason,
    },
  });

  await enqueueOrderEmail(
    tx,
    {
      template: "order.payment_divergence_alert",
      orderId: params.orderId,
      revision: params.orderRevision,
      dedupeKey: `email:order.payment_divergence_alert:${params.paymentRow.id}`,
    },
    params.jobQueue,
  );

  return refundRow.id;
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
