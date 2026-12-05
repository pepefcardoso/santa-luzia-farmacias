import type { PaymentStatus } from "./schema";

export const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  "PENDING",
  "IN_REVIEW",
  "PAID",
  "FAILED",
  "EXPIRED",
  "CANCELLED",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
] as const;

export const TERMINAL_PAYMENT_STATUSES: ReadonlySet<PaymentStatus> = new Set([
  "FAILED",
  "EXPIRED",
  "CANCELLED",
  "REFUNDED",
]);

/**
 * Authoritative payment state machine transitions (F3b-01, ADR-004).
 * Terminal states (`FAILED`, `EXPIRED`, `CANCELLED`, `REFUNDED`) have no outgoing transitions.
 */
export const PAYMENT_TRANSITIONS: Readonly<
  Record<PaymentStatus, readonly PaymentStatus[]>
> = {
  PENDING: ["IN_REVIEW", "PAID", "FAILED", "EXPIRED", "CANCELLED"],
  IN_REVIEW: ["PAID", "FAILED"],
  PAID: ["PARTIALLY_REFUNDED", "REFUNDED"],
  PARTIALLY_REFUNDED: ["REFUNDED"],
  FAILED: [],
  EXPIRED: [],
  CANCELLED: [],
  REFUNDED: [],
};

export class InvalidPaymentTransitionError extends Error {
  readonly code = "InvalidPaymentTransition" as const;
  readonly from: PaymentStatus;
  readonly to: PaymentStatus;

  constructor(from: PaymentStatus, to: PaymentStatus) {
    super(`Transição de pagamento inválida: ${from} → ${to}.`);
    this.name = "InvalidPaymentTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function isTerminalPaymentStatus(status: PaymentStatus): boolean {
  return TERMINAL_PAYMENT_STATUSES.has(status);
}

export function nextPaymentStatuses(
  from: PaymentStatus,
): readonly PaymentStatus[] {
  return PAYMENT_TRANSITIONS[from];
}

export function canTransitionPayment(
  from: PaymentStatus,
  to: PaymentStatus,
): boolean {
  if (from === to) return false;
  return PAYMENT_TRANSITIONS[from].includes(to);
}

export function assertValidPaymentTransition(
  from: PaymentStatus,
  to: PaymentStatus,
): void {
  if (!canTransitionPayment(from, to)) {
    throw new InvalidPaymentTransitionError(from, to);
  }
}
