import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { cookies as nextCookies, headers as nextHeaders } from "next/headers";
import { ADMIN_UNIT_COOKIE_NAME } from "@/lib/auth-constants";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import {
  getCustomerAuth,
  type CustomerAuthInstance,
} from "./customer-auth";
import {
  maskEmailForList,
  type ActiveAdminUnitDto,
  type CustomerActor,
  type StaffActor,
  type StaffRoleDto,
  type StaffSessionState,
  type StaffTeamListDto,
} from "./dto";
import { authorize, type Actor, type ForbiddenError } from "./policies";
import {
  customerUser,
  staffInvitation,
  staffSession,
  staffUnit,
  staffUser,
} from "./schema";
import {
  getStaffAuth,
  STAFF_SESSION_MAX_AGE_SECONDS,
  type StaffAuthInstance,
} from "./staff-auth";

export interface GetCustomerActorDeps {
  headers?: Headers;
  auth?: CustomerAuthInstance;
  db?: DbExecutor;
}

export async function getCustomerActor(
  deps?: GetCustomerActorDeps,
): Promise<CustomerActor | null> {
  const reqHeaders = deps?.headers ?? (await nextHeaders());
  const auth = deps?.auth ?? getCustomerAuth();
  const db = deps?.db ?? getDb();

  try {
    const session = await auth.api.getSession({
      headers: reqHeaders,
    });

    if (!session?.user) {
      return null;
    }

    const [userRow] = await db
      .select({
        acceptedAt: customerUser.acceptedAt,
        anonymizedAt: customerUser.anonymizedAt,
      })
      .from(customerUser)
      .where(eq(customerUser.id, session.user.id))
      .limit(1);

    if (!userRow?.acceptedAt || userRow.anonymizedAt) {
      return null;
    }

    return {
      realm: "customer",
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      emailVerified: Boolean(session.user.emailVerified),
    };
  } catch {
    return null;
  }
}

export interface GetStaffActorDeps {
  headers?: Headers;
  auth?: StaffAuthInstance;
  db?: DbExecutor;
  clock?: Clock;
}

/**
 * Returns the full staff authentication state (F1-04):
 * - Enforces absolute 12h session lifetime (createdAt + 12h > now)
 * - Immediately invalidates sessions of deactivated users (AC-6)
 * - Returns `needs_2fa_enrollment` when TOTP is not yet enabled (AC-1 / AC-2)
 */
export async function getStaffSessionState(
  deps?: GetStaffActorDeps,
): Promise<StaffSessionState> {
  const reqHeaders = deps?.headers ?? (await nextHeaders());
  const auth = deps?.auth ?? getStaffAuth();
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;

  let sessionResult: Awaited<ReturnType<typeof auth.api.getSession>>;
  try {
    sessionResult = await auth.api.getSession({
      headers: reqHeaders,
    });
  } catch {
    return { status: "unauthenticated" };
  }

  if (!sessionResult?.user || !sessionResult.session) {
    return { status: "unauthenticated" };
  }

  // Absolute 12h session cap (sliding renewal must never extend past createdAt + 12h)
  const createdAtMs = new Date(sessionResult.session.createdAt).getTime();
  const absoluteLimitMs = createdAtMs + STAFF_SESSION_MAX_AGE_SECONDS * 1_000;
  if (clock.now().getTime() >= absoluteLimitMs) {
    await db
      .delete(staffSession)
      .where(eq(staffSession.id, sessionResult.session.id))
      .catch(() => undefined);
    return { status: "unauthenticated" };
  }

  // Always check authoritative user state in DB (deactivation takes effect immediately)
  const [userRow] = await db
    .select({
      id: staffUser.id,
      name: staffUser.name,
      email: staffUser.email,
      role: staffUser.role,
      active: staffUser.active,
      twoFactorEnabled: staffUser.twoFactorEnabled,
    })
    .from(staffUser)
    .where(eq(staffUser.id, sessionResult.user.id))
    .limit(1);

  if (!userRow || !userRow.active) {
    if (userRow && !userRow.active) {
      await db
        .delete(staffSession)
        .where(eq(staffSession.userId, userRow.id))
        .catch(() => undefined);
    }
    return { status: "unauthenticated" };
  }

  const role = userRow.role as StaffRoleDto;

  if (!userRow.twoFactorEnabled) {
    return {
      status: "needs_2fa_enrollment",
      user: {
        id: userRow.id,
        name: userRow.name,
        email: userRow.email,
        role,
      },
    };
  }

  const unitRows = await db
    .select({ unitId: staffUnit.unitId })
    .from(staffUnit)
    .where(eq(staffUnit.staffId, userRow.id));

  const actor: StaffActor = {
    realm: "staff",
    id: userRow.id,
    name: userRow.name,
    email: userRow.email,
    role,
    unitIds: unitRows.map((u) => u.unitId),
    isAdmin: role === "admin",
  };

  return { status: "authenticated", actor };
}

/**
 * Returns the authenticated staff actor ONLY when active, within the 12h absolute cap,
 * and with 2FA enabled & verified (AC-2).
 */
export async function getStaffActor(
  deps?: GetStaffActorDeps,
): Promise<StaffActor | null> {
  const state = await getStaffSessionState(deps);
  return state.status === "authenticated" ? state.actor : null;
}

/**
 * Revalidates the `sl_admin_unit` cookie on every request against the actor's
 * authorized units (F1-07 AC-2). Forged or unauthorized unit IDs are ignored.
 */
export async function resolveActiveAdminUnit(
  actor: StaffActor,
  deps?: { cookieValue?: string | null; db?: DbExecutor },
): Promise<ActiveAdminUnitDto> {
  const db = deps?.db ?? getDb();
  const rawCookie =
    deps?.cookieValue !== undefined
      ? deps.cookieValue
      : (await nextCookies()).get(ADMIN_UNIT_COOKIE_NAME)?.value ?? null;

  const allowedUnits = actor.isAdmin
    ? await db
        .select({
          id: unit.id,
          slug: unit.slug,
          name: unit.name,
          shortName: unit.shortName,
        })
        .from(unit)
        .where(eq(unit.active, true))
        .orderBy(asc(unit.name))
    : actor.unitIds.length > 0
      ? await db
          .select({
            id: unit.id,
            slug: unit.slug,
            name: unit.name,
            shortName: unit.shortName,
          })
          .from(unit)
          .where(
            and(eq(unit.active, true), inArray(unit.id, [...actor.unitIds])),
          )
          .orderBy(asc(unit.name))
      : [];

  const allowedIds = new Set(allowedUnits.map((u) => u.id));

  let activeUnitId: string | null;
  if (actor.isAdmin) {
    if (!rawCookie || rawCookie === "all") {
      activeUnitId = null;
    } else {
      activeUnitId = allowedIds.has(rawCookie) ? rawCookie : null;
    }
  } else {
    activeUnitId =
      rawCookie && allowedIds.has(rawCookie)
        ? rawCookie
        : (allowedUnits[0]?.id ?? null);
  }

  return {
    units: allowedUnits,
    activeUnitId,
    canViewAllUnits: actor.isAdmin,
  };
}

/**
 * Lists all staff members (with masked e-mails) and pending invitations (admin only, F1-07).
 */
export async function listStaffTeam(
  actor: Actor,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<StaffTeamListDto, ForbiddenError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err(authz.error);
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;

  const [users, unitLinks, pendingInvites] = await Promise.all([
    db.select().from(staffUser).orderBy(asc(staffUser.name)),
    db.select().from(staffUnit),
    db
      .select()
      .from(staffInvitation)
      .where(
        and(
          isNull(staffInvitation.acceptedAt),
          isNull(staffInvitation.revokedAt),
          gt(staffInvitation.expiresAt, clock.now()),
        ),
      )
      .orderBy(desc(staffInvitation.createdAt)),
  ]);

  const unitsByStaff = new Map<string, string[]>();
  for (const link of unitLinks) {
    const arr = unitsByStaff.get(link.staffId) ?? [];
    arr.push(link.unitId);
    unitsByStaff.set(link.staffId, arr);
  }

  return ok({
    members: users.map((u) => ({
      id: u.id,
      name: u.name,
      emailMasked: maskEmailForList(u.email),
      role: u.role as StaffRoleDto,
      active: u.active,
      twoFactorEnabled: u.twoFactorEnabled,
      unitIds: unitsByStaff.get(u.id) ?? [],
      createdAt: u.createdAt.toISOString(),
    })),
    invitations: pendingInvites.map((inv) => ({
      id: inv.id,
      emailMasked: maskEmailForList(inv.email),
      role: inv.role as StaffRoleDto,
      unitIds: inv.unitIds,
      expiresAt: inv.expiresAt.toISOString(),
      createdAt: inv.createdAt.toISOString(),
    })),
  });
}

/**
 * Batch lookup of staff display names (id -> name) for cross-module operational views
 * (e.g., F2-05 stock review) without exposing staff_user schema across boundaries.
 */
export async function getStaffDisplayNames(
  ids: readonly string[],
  deps?: { db?: DbExecutor },
): Promise<Record<string, string>> {
  const uniqueIds = Array.from(new Set(ids.filter((id) => id.length > 0)));
  if (uniqueIds.length === 0) {
    return {};
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select({ id: staffUser.id, name: staffUser.name })
    .from(staffUser)
    .where(inArray(staffUser.id, uniqueIds));

  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.id] = row.name;
  }
  return map;
}

/**
 * Checks whether at least one active admin staff user has 2FA enabled (F2-08 readiness item 7).
 */
export async function hasActiveAdminWith2fa(deps?: {
  db?: DbExecutor;
}): Promise<boolean> {
  const db = deps?.db ?? getDb();
  const rows = await db
    .select({ id: staffUser.id })
    .from(staffUser)
    .where(
      and(
        eq(staffUser.role, "admin"),
        eq(staffUser.active, true),
        eq(staffUser.twoFactorEnabled, true),
      ),
    )
    .limit(1);

  return rows.length > 0;
}

export {
  ANON_ACTOR,
  authorize,
  getCapabilities,
  type Actor,
  type AnonActor,
  type AuthorizeContext,
  type ForbiddenError,
  type StaffPending2faActor,
} from "./policies";
export { type Action } from "./permissions";
export {
  customerIdentityExporter,
  findCustomerIdByEmail,
  getCustomerProfile,
  listCustomerAddresses,
  listCustomerSessions,
} from "./customer-account-commands";
