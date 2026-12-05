import { err, isErr, ok, type Result } from "@/lib/result";
import type { CustomerActor, StaffActor } from "@/modules/identity/dto";
import {
  authorize,
  type Action,
  type AnonActor,
} from "@/modules/identity/queries";
import type { PaymentError } from "./dto";

export interface PaymentSystemActor {
  readonly realm: "system";
  readonly id: string;
}

export const PAYMENT_SYSTEM_ACTOR: PaymentSystemActor = Object.freeze({
  realm: "system",
  id: "system:payments",
});

export type PaymentActor =
  | StaffActor
  | CustomerActor
  | AnonActor
  | PaymentSystemActor;

export function getPaymentActorAuditMeta(actor: PaymentActor): {
  id: string | null;
  role: string;
} {
  if (actor.realm === "staff") {
    return { id: actor.id, role: actor.role };
  }
  if (actor.realm === "customer") {
    return { id: actor.id, role: "customer" };
  }
  if (actor.realm === "anon") {
    return { id: null, role: "anon" };
  }
  return { id: actor.id, role: "system" };
}

/**
 * Authorizes a staff or system actor for unit-scoped payment operations.
 * Cross-unit staff receive `NotFound` to prevent IDOR enumeration.
 */
export function authorizeStaffPaymentAction(
  actor: PaymentActor,
  action: Action,
  unitId: string,
): Result<true, PaymentError> {
  if (actor.realm === "system") {
    return ok(true);
  }

  if (actor.realm !== "staff") {
    return err({
      code: "Forbidden",
      message: "Ação restrita à equipe autorizada.",
    });
  }

  if (!actor.isAdmin && !actor.unitIds.includes(unitId)) {
    return err({
      code: "NotFound",
      message: "Pagamento não encontrado.",
    });
  }

  const authz = authorize(actor, action, { unitId });
  if (isErr(authz)) {
    return err({
      code: "Forbidden",
      message: authz.error.message,
    });
  }

  return ok(true);
}

/**
 * Authorizes creating or viewing a payment for an order.
 * - `system`: always allowed.
 * - `staff`: requires `order.view_unit` on the order's unit (cross-unit gets `NotFound`).
 * - `customer`: allowed ONLY when `order.customerId === actor.id` (otherwise `NotFound`).
 * - `anon`: allowed ONLY when an explicit verified order-access scope is provided by caller (e.g. F3b-02 pay link).
 */
export function authorizeOrderPaymentAccess(
  actor: PaymentActor,
  orderCtx: { unitId: string; customerId: string | null },
  options?: { allowAccessLink?: boolean },
): Result<true, PaymentError> {
  if (actor.realm === "system") {
    return ok(true);
  }

  if (actor.realm === "staff") {
    return authorizeStaffPaymentAction(actor, "order.view_unit", orderCtx.unitId);
  }

  if (actor.realm === "customer") {
    if (orderCtx.customerId && orderCtx.customerId === actor.id) {
      return ok(true);
    }
    if (options?.allowAccessLink) {
      return ok(true);
    }
    return err({
      code: "NotFound",
      message: "Pedido não encontrado.",
    });
  }

  if (options?.allowAccessLink) {
    return ok(true);
  }

  return err({
    code: "Forbidden",
    message: "Acesso não autorizado ao pagamento.",
  });
}
