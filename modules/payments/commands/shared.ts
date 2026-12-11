import "server-only";
import { eq } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import type { AppDatabase } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import type { Clock } from "@/lib/time";
import type { JobQueue } from "@/modules/jobs/dto";
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { PROCESS_PAYMENT_EVENT_JOB_NAME, PROCESS_REFUND_JOB_NAME, processPaymentEventJobPayloadSchema, processRefundJobPayloadSchema, type PaymentDto, type PaymentProviderName, type RefundDto } from "../dto";
import { emitPaymentEvent } from "../events";
import { getPaymentActorAuditMeta, PAYMENT_SYSTEM_ACTOR } from "../policies";
import type { PaymentProvider } from "../provider";
import { payment, refund, type PaymentRow, type RefundRow } from "../schema";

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

export function mapPayment(row: PaymentRow): PaymentDto {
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

export function mapRefund(row: RefundRow): RefundDto {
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

export function extractPgConstraint(error: unknown): {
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

export const registeredProcessEventQueues = new WeakSet<JobQueue>();
export const registeredProcessRefundQueues = new WeakSet<JobQueue>();

export function ensureProcessEventSchemaRegistered(queue: JobQueue): void {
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

export function ensureProcessRefundSchemaRegistered(queue: JobQueue): void {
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

export async function createDivergenceRefundAndAlert(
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
