import "server-only";
import { emitDomainEvent } from "@/lib/db/audit";
import type { DbExecutor } from "@/lib/db/types";

export const PAYMENT_EVENT_TYPES = [
  "payment.created",
  "payment.status_changed",
  "payment.paid",
  "payment.expired",
  "payment.needs_review",
  "payment.reconciled",
  "refund.requested",
  "refund.pending",
  "refund.done",
  "refund.failed",
  "refund.retried",
] as const;

export type PaymentDomainEventType = (typeof PAYMENT_EVENT_TYPES)[number];

export async function emitPaymentEvent(
  tx: DbExecutor,
  input: {
    type: PaymentDomainEventType;
    paymentId: string;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await emitDomainEvent(tx, {
    type: input.type,
    aggregateType: "payment",
    aggregateId: input.paymentId,
    payload: input.payload,
  });
}
