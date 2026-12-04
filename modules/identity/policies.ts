import { err, ok, type Result } from "@/lib/result";
import type { CustomerActor, StaffActor, StaffRoleDto } from "./dto";
import {
  ACTIONS,
  MATRIX,
  type Action,
  type PermissionColumn,
} from "./permissions";

export interface AnonActor {
  readonly realm: "anon";
}

export interface StaffPending2faActor {
  readonly realm: "staff_pending_2fa";
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: StaffRoleDto;
}

export type Actor =
  | StaffActor
  | StaffPending2faActor
  | CustomerActor
  | AnonActor;

export const ANON_ACTOR: AnonActor = { realm: "anon" };

export interface AuthorizeContext {
  unitId?: string | null;
  ownerId?: string | null;
}

export interface ForbiddenError {
  readonly code: "FORBIDDEN" | "UNAUTHENTICATED";
  readonly message: string;
}

function actorToColumn(actor: Actor): PermissionColumn | null {
  switch (actor.realm) {
    case "anon":
      return "anon";
    case "customer":
      return "customer";
    case "staff":
      return actor.role;
    case "staff_pending_2fa":
      return null;
  }
}

/**
 * Single source of truth for access control decisions (F1-05).
 * Deny-by-default: unknown actions and `staff_pending_2fa` are always denied.
 */
export function authorize(
  actor: Actor,
  action: Action,
  ctx?: AuthorizeContext,
): Result<void, ForbiddenError> {
  const column = actorToColumn(actor);
  if (!column) {
    return err({
      code: "FORBIDDEN",
      message: "Configure a autenticação em dois fatores (2FA) para continuar.",
    });
  }

  const row = MATRIX[action];
  if (!row) {
    return err({
      code: "FORBIDDEN",
      message: "Acesso negado.",
    });
  }

  const level = row[column];

  switch (level) {
    case "allow":
      return ok(undefined);

    case "unit": {
      if (actor.realm !== "staff") {
        return err({ code: "FORBIDDEN", message: "Acesso negado." });
      }
      if (actor.isAdmin) {
        return ok(undefined);
      }
      if (!ctx?.unitId || !actor.unitIds.includes(ctx.unitId)) {
        return err({
          code: "FORBIDDEN",
          message: "Acesso negado para esta unidade.",
        });
      }
      return ok(undefined);
    }

    case "own": {
      if (actor.realm !== "customer") {
        return err({ code: "FORBIDDEN", message: "Acesso negado." });
      }
      if (!ctx?.ownerId || ctx.ownerId !== actor.id) {
        return err({
          code: "FORBIDDEN",
          message: "Acesso negado.",
        });
      }
      return ok(undefined);
    }

    case "deny":
    default:
      return err({
        code: "FORBIDDEN",
        message: "Acesso negado.",
      });
  }
}

/**
 * Returns actions potentially permitted for the actor (UI menu visibility only — NEVER a security boundary).
 */
export function getCapabilities(actor: Actor): Action[] {
  const column = actorToColumn(actor);
  if (!column) {
    return [];
  }

  return ACTIONS.filter((action) => MATRIX[action][column] !== "deny");
}
