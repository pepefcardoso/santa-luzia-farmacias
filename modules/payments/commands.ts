import "server-only";
import { and, count, eq, isNotNull, lte, sql } from "drizzle-orm";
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
import { getSetting } from "@/modules/settings/queries";
import {
  assertNoPaymentSensitiveData,
  computeEffectivePixExpiresAt,
  createPixPaymentInputSchema,
  paymentEventMinimalPayloadSchema,
  paymentProviderNameSchema,
  PROCESS_PAYMENT_EVENT_JOB_NAME,
  processPaymentEventJobPayloadSchema,
  type CreatePixPaymentInput,
  type HandleProviderEventResultDto,
  type PaymentDto,
  type PaymentError,
  type PaymentProviderName,
  type ProcessPaymentEventResultDto,
} from "./dto";
import { emitPaymentEvent } from "./events";
import {
  authorizeOrderPaymentAccess,
  getPaymentActorAuditMeta,
  PAYMENT_SYSTEM_ACTOR,
  type PaymentActor,
} from "./policies";
import type { PaymentProvider, WebhookHeaders } from "./provider";
import {
  resolveProviderByName,
  resolveProviderForMethod,
} from "./providers/registry";
import { payment, paymentEvent, refund, type PaymentRow } from "./schema";
import {
  assertValidPaymentTransition,
  canTransitionPayment,
  isTerminalPaymentStatus,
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

/**
 * Processes a persisted `payment_event` asynchronously (F3b-01 AC-4, AC-6, AC-7, AC-8).
 * - Confirms authoritative status via `provider.getPayment` BEFORE changing any state (AC-6).
 * - Enforces state machine transitions & terminal immutability.
 * - Handles amount mismatch (`needs_review` + manager alert, AC-7) and late payment on
 *   `PAID`/`EXPIRED`/`CANCELLED` orders (`refund` `requested` + manager alert, AC-8).
 * - Transitions `AWAITING_PAYMENT` orders ONLY via `orders.markPaid(SYSTEM_ACTOR, ...)`.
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

    const previousStatus = currentPayment.status;

    if (isTerminalPaymentStatus(previousStatus)) {
      // F3b-02 AC-4: late PAID confirmation on an EXPIRED/CANCELLED payment when the order
      // is already PAID (e.g. by another Pix), EXPIRED, or CANCELLED MUST NOT mutate the
      // terminal payment status, and MUST create a `refund` (`requested`) + manager alert.
      if (
        (previousStatus === "EXPIRED" || previousStatus === "CANCELLED") &&
        snapshot.status === "PAID"
      ) {
        const orderCtx = await getOrderPaymentContext(
          currentPayment.orderId,
          { db: tx, clock },
        );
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
              jobQueue: deps?.jobQueue,
            });

            await tx
              .update(paymentEvent)
              .set({ processedAt: now })
              .where(eq(paymentEvent.id, lockedEvent.id));

            return ok({
              paymentEventId,
              outcome: "refund_requested",
              paymentId: currentPayment.id,
              previousStatus,
              currentStatus: previousStatus,
              refundId,
            });
          }
        }
      }

      await tx
        .update(paymentEvent)
        .set({ processedAt: now })
        .where(eq(paymentEvent.id, lockedEvent.id));
      return ok({
        paymentEventId,
        outcome: "terminal_ignored",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: previousStatus,
        refundId: null,
      });
    }

    if (snapshot.status === previousStatus) {
      await tx
        .update(paymentEvent)
        .set({ processedAt: now })
        .where(eq(paymentEvent.id, lockedEvent.id));
      return ok({
        paymentEventId,
        outcome: "unchanged",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: previousStatus,
        refundId: null,
      });
    }

    if (!canTransitionPayment(previousStatus, snapshot.status)) {
      logger.warn(
        {
          paymentEventId,
          paymentId: currentPayment.id,
          fromStatus: previousStatus,
          toStatus: snapshot.status,
        },
        "Ignoring out-of-order payment status transition",
      );
      await tx
        .update(paymentEvent)
        .set({ processedAt: now })
        .where(eq(paymentEvent.id, lockedEvent.id));
      return ok({
        paymentEventId,
        outcome: "invalid_transition_ignored",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: previousStatus,
        refundId: null,
      });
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
      },
    });

    if (snapshot.status === "PAID") {
      const orderCtx = await getOrderPaymentContext(currentPayment.orderId, {
        db: tx,
        clock,
      });

      if (!orderCtx) {
        await tx
          .update(paymentEvent)
          .set({ processedAt: now })
          .where(eq(paymentEvent.id, lockedEvent.id));
        return ok({
          paymentEventId,
          outcome: "updated",
          paymentId: currentPayment.id,
          previousStatus,
          currentStatus: snapshot.status,
          refundId: null,
        });
      }

      // AC-7: Amount mismatch -> DO NOT transition order; mark needs_review + alert manager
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
          deps?.jobQueue,
        );

        await tx
          .update(paymentEvent)
          .set({ processedAt: now })
          .where(eq(paymentEvent.id, lockedEvent.id));

        return ok({
          paymentEventId,
          outcome: "needs_review",
          paymentId: currentPayment.id,
          previousStatus,
          currentStatus: snapshot.status,
          refundId: null,
        });
      }

      // AC-8: Confirmed payment for order already PAID / EXPIRED / CANCELLED (not AWAITING_PAYMENT)
      if (orderCtx.status !== "AWAITING_PAYMENT") {
        const refundId = await createDivergenceRefundAndAlert(tx, {
          paymentRow: effectivePayment,
          orderId: orderCtx.id,
          orderUnitId: orderCtx.unitId,
          orderRevision: orderCtx.revision,
          orderStatus: orderCtx.status,
          paidAmountCents: snapshot.amountCents,
          now,
          jobQueue: deps?.jobQueue,
        });

        await tx
          .update(paymentEvent)
          .set({ processedAt: now })
          .where(eq(paymentEvent.id, lockedEvent.id));

        return ok({
          paymentEventId,
          outcome: "refund_requested",
          paymentId: currentPayment.id,
          previousStatus,
          currentStatus: snapshot.status,
          refundId,
        });
      }

      // Happy path: transition order ONLY via orders.markPaid with expectedStatus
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
        const refundId = await createDivergenceRefundAndAlert(tx, {
          paymentRow: effectivePayment,
          orderId: orderCtx.id,
          orderUnitId: orderCtx.unitId,
          orderRevision: refreshedOrder?.revision ?? orderCtx.revision,
          orderStatus: refreshedOrder?.status ?? "UNKNOWN",
          paidAmountCents: snapshot.amountCents,
          now,
          jobQueue: deps?.jobQueue,
        });

        await tx
          .update(paymentEvent)
          .set({ processedAt: now })
          .where(eq(paymentEvent.id, lockedEvent.id));

        return ok({
          paymentEventId,
          outcome: "refund_requested",
          paymentId: currentPayment.id,
          previousStatus,
          currentStatus: snapshot.status,
          refundId,
        });
      }

      await emitPaymentEvent(tx, {
        type: "payment.paid",
        paymentId: currentPayment.id,
        payload: {
          orderId: orderCtx.id,
          unitId: orderCtx.unitId,
          provider: currentPayment.provider,
          amountCents: snapshot.amountCents,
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
        },
      });

      await tx
        .update(paymentEvent)
        .set({ processedAt: now })
        .where(eq(paymentEvent.id, lockedEvent.id));

      return ok({
        paymentEventId,
        outcome: "paid",
        paymentId: currentPayment.id,
        previousStatus,
        currentStatus: snapshot.status,
        refundId: null,
      });
    }

    await tx
      .update(paymentEvent)
      .set({ processedAt: now })
      .where(eq(paymentEvent.id, lockedEvent.id));

    return ok({
      paymentEventId,
      outcome: "updated",
      paymentId: currentPayment.id,
      previousStatus,
      currentStatus: snapshot.status,
      refundId: null,
    });
  });
}

/**
 * Scheduled job `payments.expire_pix` (ADR-004, F3b-01):
 * Expires `PENDING` Pix payments whose `pix_expires_at <= now`.
 * Idempotent, uses injectable clock, and locks rows with `FOR UPDATE SKIP LOCKED`.
 */
export async function runExpirePixPaymentsJob(
  deps?: Pick<PaymentCommandDeps, "db" | "clock" | "batchSize">,
): Promise<{ expiredCount: number; paymentIds: string[] }> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const batchSize = deps?.batchSize ?? 50;

  const paymentIds = await db.transaction(async (tx) => {
    const dueRows = await tx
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
      .limit(batchSize)
      .for("update", { skipLocked: true });

    const expiredIds: string[] = [];

    for (const row of dueRows) {
      assertValidPaymentTransition(row.status, "EXPIRED");

      await tx
        .update(payment)
        .set({
          status: "EXPIRED",
          updatedAt: now,
        })
        .where(eq(payment.id, row.id));

      await emitPaymentEvent(tx, {
        type: "payment.expired",
        paymentId: row.id,
        payload: {
          orderId: row.orderId,
          provider: row.provider,
          method: row.method,
        },
      });

      await recordAudit(tx, {
        actor: getPaymentActorAuditMeta(PAYMENT_SYSTEM_ACTOR),
        action: "payment.expired",
        entityType: "payment",
        entityId: row.id,
        payload: {
          orderId: row.orderId,
          provider: row.provider,
        },
      });

      expiredIds.push(row.id);
    }

    return expiredIds;
  });

  return {
    expiredCount: paymentIds.length,
    paymentIds,
  };
}
