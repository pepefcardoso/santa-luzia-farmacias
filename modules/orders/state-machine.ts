import type { FulfillmentType, OrderStatus, PaymentMode } from "./schema";

export const ALL_ORDER_STATUSES: readonly OrderStatus[] = [
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "CONFIRMED_PAY_AT_STORE",
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
  "COMPLETED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
  "REFUNDED",
] as const;

export interface OrderTransitionContext {
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
}

export class InvalidTransitionError extends Error {
  readonly code = "InvalidTransition" as const;
  readonly from: OrderStatus;
  readonly to: OrderStatus;

  constructor(from: OrderStatus, to: OrderStatus, reason?: string) {
    super(
      reason
        ? `Invalid order transition ${from} -> ${to}: ${reason}`
        : `Invalid order transition ${from} -> ${to}`,
    );
    this.name = "InvalidTransitionError";
    this.from = from;
    this.to = to;
  }
}

/**
 * Single authoritative transition table (docs/design/order-lifecycle.md, ADR-007, AGENTS.md Invariant 5).
 * Protected file — requires human review (`needs-human`).
 */
export const ORDER_TRANSITIONS: Readonly<
  Record<OrderStatus, readonly OrderStatus[]>
> = {
  PENDING_CONFIRMATION: [
    "AWAITING_PAYMENT",
    "CONFIRMED_PAY_AT_STORE",
    "REJECTED",
    "CANCELLED",
    "EXPIRED",
  ],
  AWAITING_PAYMENT: ["PAID", "EXPIRED", "CANCELLED"],
  CONFIRMED_PAY_AT_STORE: ["PREPARING", "EXPIRED", "CANCELLED"],
  PAID: ["PREPARING", "CANCELLED"],
  PREPARING: ["READY", "OUT_FOR_DELIVERY", "CANCELLED"],
  READY: ["COMPLETED", "CANCELLED"],
  OUT_FOR_DELIVERY: ["COMPLETED", "CANCELLED"],
  CANCELLED: ["REFUNDED"],
  EXPIRED: ["PENDING_CONFIRMATION"],
  COMPLETED: [],
  REJECTED: [],
  REFUNDED: [],
};

export function canTransition(
  from: OrderStatus,
  to: OrderStatus,
  ctx: OrderTransitionContext,
): boolean {
  const allowed = ORDER_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    return false;
  }

  if (from === "PENDING_CONFIRMATION" && to === "AWAITING_PAYMENT") {
    return ctx.paymentMode === "online";
  }

  if (from === "PENDING_CONFIRMATION" && to === "CONFIRMED_PAY_AT_STORE") {
    return (
      ctx.paymentMode === "pay_at_store" && ctx.fulfillmentType === "pickup"
    );
  }

  if (from === "PREPARING" && to === "READY") {
    return ctx.fulfillmentType === "pickup";
  }

  if (from === "PREPARING" && to === "OUT_FOR_DELIVERY") {
    return ctx.fulfillmentType === "delivery";
  }

  return true;
}

export function nextStatuses(
  status: OrderStatus,
  ctx: OrderTransitionContext,
): OrderStatus[] {
  return ORDER_TRANSITIONS[status].filter((to) => canTransition(status, to, ctx));
}

export function assertValidOrderTransition(
  from: OrderStatus,
  to: OrderStatus,
  ctx: OrderTransitionContext,
): void {
  if (!canTransition(from, to, ctx)) {
    throw new InvalidTransitionError(from, to);
  }
}

export const REVISABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  "PENDING_CONFIRMATION",
  "PREPARING",
] as const;

export function isRevisableStatus(status: OrderStatus): boolean {
  return REVISABLE_ORDER_STATUSES.includes(status);
}

export function isTerminalStatus(status: OrderStatus): boolean {
  return status === "COMPLETED" || status === "REJECTED" || status === "REFUNDED";
}
