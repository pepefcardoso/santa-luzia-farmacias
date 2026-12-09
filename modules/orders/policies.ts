import { err, isErr, isOk, ok, type Result } from "@/lib/result";
import type {
  CustomerActor,
  StaffActor,
} from "@/modules/identity/dto";
import {
  authorize,
  type Action,
  type AnonActor,
} from "@/modules/identity/queries";
import type {
  FulfillmentType,
  OrderError,
  OrderStatus,
  PaymentMode,
  StaffOrderAllowedActionsDto,
} from "./dto";
import { isReschedulableDeliveryStatus } from "./delivery-ops";
import { isRevisableStatus, nextStatuses } from "./state-machine";

export interface SystemActor {
  readonly realm: "system";
  readonly id: string;
}

export const SYSTEM_ACTOR: SystemActor = Object.freeze({
  realm: "system",
  id: "system",
});

export type OrderActor = StaffActor | CustomerActor | AnonActor | SystemActor;

export function getOrderActorMeta(actor: OrderActor): {
  actorType: "staff" | "customer" | "system";
  actorId: string | null;
  auditRole: string;
} {
  if (actor.realm === "staff") {
    return { actorType: "staff", actorId: actor.id, auditRole: actor.role };
  }
  if (actor.realm === "customer") {
    return { actorType: "customer", actorId: actor.id, auditRole: "customer" };
  }
  if (actor.realm === "anon") {
    return { actorType: "customer", actorId: null, auditRole: "anon" };
  }
  return { actorType: "system", actorId: actor.id, auditRole: "system" };
}

/**
 * Authorizes a staff action against an already-loaded order's `unitId` (F3a-01 AC-10, AC-21).
 *
 * Cross-unit staff ALWAYS receive `NotFound` (never `Forbidden`) so the admin UI
 * responds 404 without leaking order existence across units.
 */
export function authorizeStaffOrderAction(
  actor: OrderActor,
  action: Action,
  orderUnitId: string,
): Result<true, OrderError> {
  if (actor.realm === "system") {
    return ok(true);
  }

  if (actor.realm !== "staff") {
    return err({
      code: "Forbidden",
      message: "Ação restrita à equipe autorizada.",
    });
  }

  // Cross-unit staff get NotFound instead of Forbidden (F3a-01 AC-21)
  if (!actor.isAdmin && !actor.unitIds.includes(orderUnitId)) {
    return err({
      code: "NotFound",
      message: "Pedido não encontrado.",
    });
  }

  const authz = authorize(actor, action, { unitId: orderUnitId });
  if (isErr(authz)) {
    return err({
      code: "Forbidden",
      message: authz.error.message,
    });
  }

  return ok(true);
}

/**
 * Computes the exact set of UI actions permitted for a staff actor on a specific order:
 * `nextStatuses(order.status, ctx)` ∩ `authorize(actor, action, { unitId })` (F3a-04).
 * Always evaluated on the server; UI buttons are strictly driven by this result.
 */
export function computeAllowedStaffOrderActions(
  actor: StaffActor,
  order: {
    unitId: string;
    status: OrderStatus;
    fulfillmentType: FulfillmentType;
    paymentMode: PaymentMode;
    paidAt: Date | string | null;
    storePaymentRecordedAt: Date | string | null;
  },
): StaffOrderAllowedActionsDto {
  const next = nextStatuses(order.status, {
    fulfillmentType: order.fulfillmentType,
    paymentMode: order.paymentMode,
  });

  const can = (action: Action): boolean =>
    isOk(authorizeStaffOrderAction(actor, action, order.unitId));

  const canConfirmTarget =
    next.includes("CONFIRMED_PAY_AT_STORE") ||
    next.includes("AWAITING_PAYMENT");
  const canConfirm = canConfirmTarget && can("order.confirm_or_adjust");
  const canRevise =
    isRevisableStatus(order.status) && can("order.confirm_or_adjust");
  const canAdjustAndConfirm = canConfirm && canRevise;
  const canReject =
    next.includes("REJECTED") && can("order.confirm_or_adjust");
  const canStartPreparing =
    next.includes("PREPARING") && can("order.update_fulfillment");
  const canMarkReady =
    next.includes("READY") && can("order.update_fulfillment");
  const canMarkOutForDelivery =
    next.includes("OUT_FOR_DELIVERY") && can("order.update_fulfillment");
  const canRecordDeliveryAttemptFailed =
    order.fulfillmentType === "delivery" &&
    order.status === "OUT_FOR_DELIVERY" &&
    can("order.update_fulfillment");
  const canRescheduleDelivery =
    order.fulfillmentType === "delivery" &&
    isReschedulableDeliveryStatus(order.status) &&
    can("order.update_fulfillment");

  const needsStorePayment =
    order.paymentMode === "pay_at_store" && !order.storePaymentRecordedAt;
  const canRecordStorePayment =
    order.paymentMode === "pay_at_store" &&
    next.includes("COMPLETED") &&
    !order.storePaymentRecordedAt &&
    can("order.record_store_payment");
  const canComplete =
    next.includes("COMPLETED") &&
    can("order.update_fulfillment") &&
    (!needsStorePayment || can("order.record_store_payment"));

  const canCancelRequiresManager =
    order.status === "PAID" ||
    order.paidAt !== null ||
    order.status === "PREPARING";
  // In PENDING_CONFIRMATION, staff use Reject (Recusar); Cancel applies post-confirmation
  const canCancelStatus =
    order.status !== "PENDING_CONFIRMATION" && next.includes("CANCELLED");
  const canCancel =
    canCancelStatus &&
    can(
      canCancelRequiresManager
        ? "order.cancel_paid"
        : "order.confirm_or_adjust",
    );

  const canReopen =
    order.status === "EXPIRED" &&
    next.includes("PENDING_CONFIRMATION") &&
    can("order.reopen_expired");

  const canRecordTrier = can("order.record_trier");
  const canResendPaymentLink =
    order.status === "AWAITING_PAYMENT" &&
    order.paymentMode === "online" &&
    can("order.resend_payment_link");
  const canRefund = can("payment.refund");

  return {
    canConfirm,
    canRevise,
    canAdjustAndConfirm,
    canReject,
    canStartPreparing,
    canMarkReady,
    canMarkOutForDelivery,
    canRecordDeliveryAttemptFailed,
    canRescheduleDelivery,
    canRecordStorePayment,
    canComplete,
    canCancel,
    canCancelRequiresManager,
    canReopen,
    canRecordTrier,
    canResendPaymentLink,
    canRefund,
  };
}
