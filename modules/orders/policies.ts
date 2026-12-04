import { err, isErr, ok, type Result } from "@/lib/result";
import type {
  CustomerActor,
  StaffActor,
} from "@/modules/identity/dto";
import {
  authorize,
  type Action,
  type AnonActor,
} from "@/modules/identity/queries";
import type { OrderError } from "./dto";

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
