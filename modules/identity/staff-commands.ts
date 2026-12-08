import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { cookies as nextCookies, headers as nextHeaders } from "next/headers";
import type { Logger } from "pino";
import {
  ADMIN_UNIT_COOKIE_NAME,
  STAFF_AUTH_BASE_PATH,
  STAFF_SECURE_TWO_FACTOR_COOKIE_NAME,
  STAFF_TWO_FACTOR_COOKIE_NAME,
} from "@/lib/auth-constants";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import type { AppDatabase, DbExecutor } from "@/lib/db/types";
import { getEnv } from "@/lib/env";
import { logger as defaultLogger } from "@/lib/logger";
import { pseudonymize } from "@/lib/pseudonym";
import { consume, peekRateLimit, resetRateLimit } from "@/lib/rate-limit";
import { err, isErr, isOk, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { buildAppUrl } from "@/lib/url";
import { sendEmail } from "@/modules/notifications/commands";
import type { EmailTransport } from "@/modules/notifications/dto";
import {
  changeOwnStaffPasswordSchema,
  createStaffInvitationSchema,
  GENERIC_INVITATION_ERROR,
  GENERIC_STAFF_LOGIN_ERROR,
  NORMALIZED_FORGOT_PASSWORD_MESSAGE,
  regenerateBackupCodesSchema,
  selectAdminUnitSchema,
  staffAcceptInviteSchema,
  staffBackupCodeSchema,
  staffForgotPasswordSchema,
  staffResetPasswordSchema,
  staffSignInSchema,
  staffStartTotpSchema,
  staffTotpCodeSchema,
  updateStaffRoleAndUnitsSchema,
  type CustomerFieldErrors,
  type StaffActor,
  type StaffAuthError,
} from "./dto";
import { parseStaffAuthEnv } from "./env";
import { authorize, type Actor } from "./policies";
import { getStaffSessionState } from "./queries";
import {
  staffAccount,
  staffInvitation,
  staffSession,
  staffUnit,
  staffUser,
} from "./schema";
import { getStaffAuth, type StaffAuthInstance } from "./staff-auth";

const INVITATION_TTL_MS = 72 * 60 * 60 * 1_000; // 72 hours
const STAFF_LOGIN_LOCKOUT_LIMIT = 5;
const STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS = 15 * 60; // 15 minutes

export interface StaffCommandDeps {
  auth?: StaffAuthInstance;
  db?: AppDatabase;
  headers?: Headers;
  clock?: Clock;
  logger?: Logger;
  secret?: string;
  emailTransport?: EmailTransport;
  emailFrom?: string;
  baseUrl?: string;
  skipEmail?: boolean;
}

const ALLOWLISTED_STAFF_ROUTES: ReadonlySet<string> = new Set([
  "GET /get-session",
  "POST /sign-out",
]);

function normalizeStaffSubpath(pathname: string): string | null {
  if (!pathname.startsWith(STAFF_AUTH_BASE_PATH)) {
    return null;
  }
  const rest = pathname.slice(STAFF_AUTH_BASE_PATH.length);
  const trimmed =
    rest.endsWith("/") && rest.length > 1 ? rest.slice(0, -1) : rest;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/**
 * Allowlisted HTTP handler for `/api/auth/staff/[...all]` (F1-04 AC-7).
 * Blocks public sign-up and all direct auth mutations; returns 404 outside allowlist.
 */
export async function handleStaffAuthRequest(
  request: Request,
  deps?: { auth?: StaffAuthInstance },
): Promise<Response> {
  const url = new URL(request.url);
  const subpath = normalizeStaffSubpath(url.pathname);
  const routeKey = subpath ? `${request.method.toUpperCase()} ${subpath}` : "";

  if (!ALLOWLISTED_STAFF_ROUTES.has(routeKey)) {
    return Response.json(
      { error: "Not found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const auth = deps?.auth ?? getStaffAuth();
  const response = await auth.handler(request);
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function resolveStaffSecret(deps?: Pick<StaffCommandDeps, "secret">): string {
  return deps?.secret ?? parseStaffAuthEnv().secret;
}

function extractTwoFactorCookieValue(headers: Headers): string | null {
  const cookieHeader = headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (
      (name === STAFF_SECURE_TWO_FACTOR_COOKIE_NAME ||
        name === STAFF_TWO_FACTOR_COOKIE_NAME) &&
      val.length > 0
    ) {
      return val;
    }
  }
  return null;
}

function toFieldErrors(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): CustomerFieldErrors {
  const fieldErrors: CustomerFieldErrors = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : "_form";
    const existing = fieldErrors[key] ?? [];
    existing.push(issue.message);
    fieldErrors[key] = existing;
  }
  return fieldErrors;
}

function getApiErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const body = (error as { body?: { code?: unknown } }).body;
  if (body && typeof body.code === "string") return body.code;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

async function safeAudit(
  db: DbExecutor,
  log: Logger,
  input: Parameters<typeof recordAudit>[1],
): Promise<void> {
  try {
    await recordAudit(db, input);
  } catch {
    log.error(
      { action: input.action, entityType: input.entityType },
      "Failed to record staff audit log",
    );
  }
}

async function insertStaffInvitation(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<
  Result<
    { invitationId: string; token: string; inviteUrl: string; expiresAt: Date },
    StaffAuthError
  >
> {
  const parsed = createStaffInvitationSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Dados do convite inválidos.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const log = deps?.logger ?? defaultLogger;

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(clock.now().getTime() + INVITATION_TTL_MS);

  const [row] = await db
    .insert(staffInvitation)
    .values({
      email: parsed.data.email,
      role: parsed.data.role,
      unitIds: parsed.data.unitIds,
      tokenHash,
      expiresAt,
      invitedBy: parsed.data.invitedBy ?? null,
    })
    .returning({ id: staffInvitation.id });

  if (!row) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível criar o convite.",
    });
  }

  const staffSecret = resolveStaffSecret(deps);
  await safeAudit(db, log, {
    actor: { id: parsed.data.invitedBy ?? "system", role: "admin" },
    action: "staff.invitation_created",
    entityType: "staff_invitation",
    entityId: row.id,
    payload: {
      role: parsed.data.role,
      subjectHash: pseudonymize(parsed.data.email, staffSecret, "audit-email"),
      unitCount: parsed.data.unitIds.length,
    },
  });

  const actionPath = `/admin/convite/${encodeURIComponent(rawToken)}`;
  const inviteUrl = buildAppUrl(actionPath, { baseUrl: deps?.baseUrl });

  if (!deps?.skipEmail) {
    void sendEmail(
      {
        to: parsed.data.email,
        template: "staff.invite",
        data: {
          name: "Equipe Santa Luzia",
          role: parsed.data.role,
          actionPath,
          expiresInHours: 72,
        },
      },
      {
        transport: deps?.emailTransport,
        from: deps?.emailFrom,
        baseUrl: deps?.baseUrl,
        logger: log,
      },
    ).catch(() => {
      log.error(
        { action: "staff.invitation_created", invitationId: row.id },
        "Async staff invitation email dispatch failed",
      );
    });
  }

  return ok({
    invitationId: row.id,
    token: rawToken,
    inviteUrl,
    expiresAt,
  });
}

/**
 * Bootstrap-only invitation creator for `scripts/create-admin.ts` (never exposed in app actions).
 */
export async function createBootstrapAdminInvitation(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<
  Result<
    { invitationId: string; token: string; inviteUrl: string; expiresAt: Date },
    StaffAuthError
  >
> {
  return insertStaffInvitation(rawInput, deps);
}

export async function createStaffInvitation(
  actor: Actor,
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<
  Result<
    { invitationId: string; token: string; inviteUrl: string; expiresAt: Date },
    StaffAuthError
  >
> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err({ code: "UNAUTHORIZED", message: authz.error.message });
  }

  const enriched =
    rawInput && typeof rawInput === "object"
      ? {
          ...(rawInput as Record<string, unknown>),
          invitedBy: actor.realm === "staff" ? actor.id : null,
        }
      : rawInput;

  return insertStaffInvitation(enriched, deps);
}

export async function revokeStaffInvitation(
  actor: Actor,
  invitationId: string,
  deps?: StaffCommandDeps,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err({ code: "UNAUTHORIZED", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const log = deps?.logger ?? defaultLogger;

  const [updated] = await db
    .update(staffInvitation)
    .set({ revokedAt: clock.now() })
    .where(
      and(
        eq(staffInvitation.id, invitationId),
        isNull(staffInvitation.acceptedAt),
        isNull(staffInvitation.revokedAt),
      ),
    )
    .returning({ id: staffInvitation.id });

  if (!updated) {
    return err({
      code: "INVALID_INVITATION",
      message: GENERIC_INVITATION_ERROR,
    });
  }

  await safeAudit(db, log, {
    actor: {
      id: actor.realm === "staff" ? actor.id : null,
      role: actor.realm === "staff" ? actor.role : "staff",
    },
    action: "staff.invitation_revoked",
    entityType: "staff_invitation",
    entityId: invitationId,
    payload: { realm: "staff" },
  });

  return ok({ ok: true });
}

export async function acceptStaffInvitation(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<Result<{ userId: string }, StaffAuthError>> {
  const parsed = staffAcceptInviteSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique os campos informados.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getStaffAuth();
  const clock = deps?.clock ?? systemClock;
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  const tokenHash = sha256Hex(parsed.data.token);
  const now = clock.now();

  const [invite] = await db
    .select()
    .from(staffInvitation)
    .where(
      and(
        eq(staffInvitation.tokenHash, tokenHash),
        isNull(staffInvitation.acceptedAt),
        isNull(staffInvitation.revokedAt),
        gt(staffInvitation.expiresAt, now),
      ),
    )
    .limit(1);

  if (!invite) {
    return err({
      code: "INVALID_INVITATION",
      message: GENERIC_INVITATION_ERROR,
    });
  }

  const [existingUser] = await db
    .select({ id: staffUser.id })
    .from(staffUser)
    .where(eq(staffUser.email, invite.email))
    .limit(1);

  if (existingUser) {
    return err({
      code: "INVALID_INVITATION",
      message: GENERIC_INVITATION_ERROR,
    });
  }

  // Use Better Auth's internal password hasher (never custom hash)
  const authContext = await auth.$context;
  const hashedPassword = await authContext.password.hash(parsed.data.password);
  const userId = randomUUID();

  const claimed = await db.transaction(async (tx) => {
    const [claimedInvite] = await tx
      .update(staffInvitation)
      .set({ acceptedAt: now })
      .where(
        and(
          eq(staffInvitation.id, invite.id),
          isNull(staffInvitation.acceptedAt),
          isNull(staffInvitation.revokedAt),
          gt(staffInvitation.expiresAt, now),
        ),
      )
      .returning({ id: staffInvitation.id });

    if (!claimedInvite) {
      return false;
    }

    await tx.insert(staffUser).values({
      id: userId,
      name: parsed.data.name,
      email: invite.email,
      emailVerified: true,
      role: invite.role,
      active: true,
      twoFactorEnabled: false,
      invitedBy: invite.invitedBy,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(staffAccount).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: hashedPassword,
      createdAt: now,
      updatedAt: now,
    });

    if (invite.unitIds.length > 0) {
      await tx.insert(staffUnit).values(
        invite.unitIds.map((unitId) => ({
          staffId: userId,
          unitId,
        })),
      );
    }

    await recordAudit(tx, {
      actor: { id: userId, role: invite.role },
      action: "staff.invitation_accepted",
      entityType: "staff_invitation",
      entityId: invite.id,
      payload: { role: invite.role },
    });

    return true;
  });

  if (!claimed) {
    return err({
      code: "INVALID_INVITATION",
      message: GENERIC_INVITATION_ERROR,
    });
  }

  // Create restricted initial session (2FA not yet enabled -> only /admin/2fa/setup allowed)
  await auth.api.signInEmail({
    headers: reqHeaders,
    body: {
      email: invite.email,
      password: parsed.data.password,
    },
  });

  return ok({ userId });
}

export async function signInStaff(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<Result<{ step: "verify_2fa" | "setup_2fa" }, StaffAuthError>> {
  const parsed = staffSignInSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique os campos informados.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getStaffAuth();
  const clock = deps?.clock ?? systemClock;
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  const staffSecret = resolveStaffSecret(deps);
  const lockoutKey = `staff_login:${pseudonymize(parsed.data.email, staffSecret, "staff-lockout")}`;
  const subjectHash = pseudonymize(parsed.data.email, staffSecret, "audit-email");

  // AC-5: 5 failed attempts lock out for 15 minutes even with the right password
  const lockStatus = await peekRateLimit(
    lockoutKey,
    {
      limit: STAFF_LOGIN_LOCKOUT_LIMIT,
      windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
    },
    { db, clock },
  );

  if (!lockStatus.allowed) {
    await safeAudit(db, log, {
      actor: { id: null, role: "staff" },
      action: "staff.login_locked",
      entityType: "staff_user",
      entityId: null,
      payload: { subjectHash },
    });
    return err({
      code: "LOCKED_OUT",
      message: GENERIC_STAFF_LOGIN_ERROR,
    });
  }

  // Check active flag before signing in so deactivated users never get a session
  const [userRow] = await db
    .select({
      id: staffUser.id,
      active: staffUser.active,
      role: staffUser.role,
      twoFactorEnabled: staffUser.twoFactorEnabled,
    })
    .from(staffUser)
    .where(eq(staffUser.email, parsed.data.email))
    .limit(1);

  if (userRow && !userRow.active) {
    await consume(
      lockoutKey,
      {
        limit: STAFF_LOGIN_LOCKOUT_LIMIT,
        windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
      },
      { db, clock },
    );
    await safeAudit(db, log, {
      actor: { id: userRow.id, role: userRow.role },
      action: "staff.login_failed",
      entityType: "staff_user",
      entityId: userRow.id,
      payload: { subjectHash, reason: "inactive" },
    });
    return err({
      code: "INVALID_CREDENTIALS",
      message: GENERIC_STAFF_LOGIN_ERROR,
    });
  }

  try {
    const response = await auth.api.signInEmail({
      headers: reqHeaders,
      body: {
        email: parsed.data.email,
        password: parsed.data.password,
      },
    });

    await resetRateLimit(lockoutKey, { db });

    if (
      response &&
      typeof response === "object" &&
      "twoFactorRedirect" in response &&
      response.twoFactorRedirect
    ) {
      return ok({ step: "verify_2fa" });
    }

    return ok({ step: "setup_2fa" });
  } catch {
    await consume(
      lockoutKey,
      {
        limit: STAFF_LOGIN_LOCKOUT_LIMIT,
        windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
      },
      { db, clock },
    );
    await safeAudit(db, log, {
      actor: { id: userRow?.id ?? null, role: userRow?.role ?? "staff" },
      action: "staff.login_failed",
      entityType: "staff_user",
      entityId: userRow?.id ?? null,
      payload: { subjectHash },
    });
    return err({
      code: "INVALID_CREDENTIALS",
      message: GENERIC_STAFF_LOGIN_ERROR,
    });
  }
}

export async function startStaffTotpSetup(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<
  Result<
    { totpURI: string; manualSecret: string; backupCodes: string[] },
    StaffAuthError
  >
> {
  const parsed = staffStartTotpSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Informe sua senha para gerar o código 2FA.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getStaffAuth();
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  try {
    const result = await auth.api.enableTwoFactor({
      headers: reqHeaders,
      body: {
        password: parsed.data.password,
      },
    });

    if (!result || !("totpURI" in result) || !result.totpURI) {
      return err({
        code: "INTERNAL_ERROR",
        message: "Não foi possível iniciar a configuração do 2FA.",
      });
    }

    const parsedUri = new URL(result.totpURI);
    const manualSecret = parsedUri.searchParams.get("secret") ?? "";
    const backupCodes = Array.isArray(result.backupCodes)
      ? result.backupCodes
      : [];

    return ok({
      totpURI: result.totpURI,
      manualSecret,
      backupCodes,
    });
  } catch {
    return err({
      code: "INVALID_CREDENTIALS",
      message: "Senha incorreta ou sessão expirada.",
    });
  }
}

export async function confirmStaffTotpSetup(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const parsed = staffTotpCodeSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Informe o código de 6 dígitos.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getStaffAuth();
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  try {
    const verified = await auth.api.verifyTOTP({
      headers: reqHeaders,
      body: {
        code: parsed.data.code,
      },
    });

    const userId =
      verified &&
      typeof verified === "object" &&
      "user" in verified &&
      verified.user &&
      typeof verified.user === "object" &&
      "id" in verified.user &&
      typeof verified.user.id === "string"
        ? verified.user.id
        : null;

    await safeAudit(db, log, {
      actor: { id: userId, role: "staff" },
      action: "staff.2fa_enabled",
      entityType: "staff_user",
      entityId: userId,
      payload: { method: "totp" },
    });

    return ok({ ok: true });
  } catch {
    return err({
      code: "INVALID_2FA_CODE",
      message: "Código inválido ou expirado. Tente novamente.",
    });
  }
}

export async function verifyStaffTwoFactor(
  rawInput: { mode: "totp" | "backup"; code: string },
  deps?: StaffCommandDeps,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const schema =
    rawInput.mode === "backup" ? staffBackupCodeSchema : staffTotpCodeSchema;
  const parsed = schema.safeParse({ code: rawInput.code });
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Informe um código válido.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getStaffAuth();
  const clock = deps?.clock ?? systemClock;
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());
  const staffSecret = resolveStaffSecret(deps);

  const twoFactorCookie = extractTwoFactorCookieValue(reqHeaders);
  const lockoutKey = twoFactorCookie
    ? `staff_2fa:${pseudonymize(twoFactorCookie, staffSecret, "staff-2fa-lockout")}`
    : null;

  if (lockoutKey) {
    const lockStatus = await peekRateLimit(
      lockoutKey,
      {
        limit: STAFF_LOGIN_LOCKOUT_LIMIT,
        windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
      },
      { db, clock },
    );

    if (!lockStatus.allowed) {
      await safeAudit(db, log, {
        actor: { id: null, role: "staff" },
        action: "staff.2fa_locked",
        entityType: "staff_user",
        entityId: null,
        payload: { method: rawInput.mode },
      });
      return err({
        code: "LOCKED_OUT",
        message: GENERIC_STAFF_LOGIN_ERROR,
      });
    }
  }

  try {
    const result =
      rawInput.mode === "backup"
        ? await auth.api.verifyBackupCode({
            headers: reqHeaders,
            body: { code: parsed.data.code },
          })
        : await auth.api.verifyTOTP({
            headers: reqHeaders,
            body: { code: parsed.data.code },
          });

    if (lockoutKey) {
      await resetRateLimit(lockoutKey, { db });
    }

    const userId =
      result &&
      typeof result === "object" &&
      "user" in result &&
      result.user &&
      typeof result.user === "object" &&
      "id" in result.user &&
      typeof result.user.id === "string"
        ? result.user.id
        : null;

    await safeAudit(db, log, {
      actor: { id: userId, role: "staff" },
      action:
        rawInput.mode === "backup" ? "staff.2fa_backup_used" : "staff.login",
      entityType: "staff_user",
      entityId: userId,
      payload: { method: rawInput.mode },
    });

    return ok({ ok: true });
  } catch {
    if (lockoutKey) {
      await consume(
        lockoutKey,
        {
          limit: STAFF_LOGIN_LOCKOUT_LIMIT,
          windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
        },
        { db, clock },
      );
    }
    await safeAudit(db, log, {
      actor: { id: null, role: "staff" },
      action: "staff.2fa_failed",
      entityType: "staff_user",
      entityId: null,
      payload: { method: rawInput.mode },
    });
    return err({
      code: "INVALID_2FA_CODE",
      message: "Código inválido ou já utilizado.",
    });
  }
}

export async function signOutStaff(
  deps?: StaffCommandDeps,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getStaffAuth();
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  const state = await getStaffSessionState({
    auth,
    db,
    headers: reqHeaders,
    clock: deps?.clock,
  });

  try {
    await auth.api.signOut({ headers: reqHeaders });

    const actorId =
      state.status === "authenticated"
        ? state.actor.id
        : state.status === "needs_2fa_enrollment"
          ? state.user.id
          : null;

    if (actorId) {
      await safeAudit(db, log, {
        actor: { id: actorId, role: "staff" },
        action: "staff.logout",
        entityType: "staff_user",
        entityId: actorId,
        payload: { realm: "staff" },
      });
    }

    return ok({ ok: true });
  } catch (error) {
    log.warn(
      { action: "staff.logout", errorCode: getApiErrorCode(error) ?? "UNKNOWN" },
      "Staff sign-out failed",
    );
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível encerrar a sessão.",
    });
  }
}

export async function requestStaffPasswordReset(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<Result<{ message: string }, StaffAuthError>> {
  const parsed = staffForgotPasswordSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Informe um e-mail válido.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getStaffAuth();
  const log = deps?.logger ?? defaultLogger;

  try {
    await auth.api.requestPasswordReset({
      body: { email: parsed.data.email },
    });
  } catch (error) {
    log.info(
      {
        action: "staff.password_reset_request",
        errorCode: getApiErrorCode(error) ?? "UNKNOWN",
      },
      "Staff password reset request completed",
    );
  }

  return ok({ message: NORMALIZED_FORGOT_PASSWORD_MESSAGE });
}

export async function resetStaffPassword(
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<Result<{ message: string }, StaffAuthError>> {
  const parsed = staffResetPasswordSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique os campos informados.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const db = deps?.db ?? getDb();
  const auth = deps?.auth ?? getStaffAuth();
  const log = deps?.logger ?? defaultLogger;

  try {
    await auth.api.resetPassword({
      body: {
        token: parsed.data.token,
        newPassword: parsed.data.newPassword,
      },
    });

    await safeAudit(db, log, {
      actor: { id: null, role: "staff" },
      action: "staff.password_reset",
      entityType: "staff_user",
      entityId: null,
      payload: { realm: "staff" },
    });

    return ok({
      message: "Senha redefinida com sucesso. Entre novamente com seu 2FA.",
    });
  } catch {
    return err({
      code: "INVALID_TOKEN",
      message: "Este link de redefinição é inválido ou expirou.",
    });
  }
}

export async function revokeStaffSessions(
  actor: Actor,
  staffId: string,
  deps?: Pick<StaffCommandDeps, "db" | "logger">,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err({ code: "UNAUTHORIZED", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;

  await db.delete(staffSession).where(eq(staffSession.userId, staffId));

  await safeAudit(db, log, {
    actor: {
      id: actor.realm === "staff" ? actor.id : null,
      role: actor.realm === "staff" ? actor.role : "system",
    },
    action: "staff.sessions_revoked",
    entityType: "staff_user",
    entityId: staffId,
    payload: { realm: "staff" },
  });

  return ok({ ok: true });
}

export async function deactivateStaffUser(
  actor: Actor,
  staffId: string,
  deps?: Pick<StaffCommandDeps, "db" | "logger" | "clock">,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err({ code: "UNAUTHORIZED", message: authz.error.message });
  }

  if (actor.realm === "staff" && actor.id === staffId) {
    return err({
      code: "INVALID_INPUT",
      message: "Você não pode desativar a própria conta.",
    });
  }

  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const txResult = await db.transaction(async (tx): Promise<Result<{ ok: true }, StaffAuthError>> => {
    // Lock all active admins with FOR UPDATE so concurrent deactivations/demotions cannot leave 0 admins
    const lockedAdmins = await tx
      .select({ id: staffUser.id })
      .from(staffUser)
      .where(and(eq(staffUser.role, "admin"), eq(staffUser.active, true)))
      .for("update");

    const [target] = await tx
      .select({ id: staffUser.id, role: staffUser.role, active: staffUser.active })
      .from(staffUser)
      .where(eq(staffUser.id, staffId))
      .for("update");

    if (!target) {
      return err({ code: "INVALID_INPUT", message: "Colaborador não encontrado." });
    }

    if (target.role === "admin" && target.active && lockedAdmins.length <= 1) {
      return err({
        code: "INVALID_INPUT",
        message: "Não é possível desativar o último administrador ativo.",
      });
    }

    await tx
      .update(staffUser)
      .set({ active: false, updatedAt: now })
      .where(eq(staffUser.id, staffId));

    // Revoke sessions inside the same transaction
    await tx.delete(staffSession).where(eq(staffSession.userId, staffId));

    await recordAudit(tx, {
      actor: {
        id: actor.realm === "staff" ? actor.id : null,
        role: actor.realm === "staff" ? actor.role : "admin",
      },
      action: "staff.deactivated",
      entityType: "staff_user",
      entityId: staffId,
      payload: { realm: "staff" },
    });

    return ok({ ok: true });
  });

  if (isOk(txResult)) {
    log.info(
      { action: "staff.deactivated", targetId: staffId },
      "Staff user deactivated and sessions revoked",
    );
  }

  return txResult;
}

export async function reactivateStaffUser(
  actor: Actor,
  staffId: string,
  deps?: Pick<StaffCommandDeps, "db" | "logger" | "clock">,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err({ code: "UNAUTHORIZED", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;
  const clock = deps?.clock ?? systemClock;

  await db
    .update(staffUser)
    .set({ active: true, updatedAt: clock.now() })
    .where(eq(staffUser.id, staffId));

  await safeAudit(db, log, {
    actor: {
      id: actor.realm === "staff" ? actor.id : null,
      role: actor.realm === "staff" ? actor.role : "admin",
    },
    action: "staff.reactivated",
    entityType: "staff_user",
    entityId: staffId,
    payload: { realm: "staff" },
  });

  return ok({ ok: true });
}

/**
 * Updates a staff member's role and assigned units (F1-07 AC-3 & AC-5).
 * - Forbids changing own role.
 * - Forbids demoting the last active admin.
 * - Revokes all active sessions of the affected user.
 */
export async function updateStaffRoleAndUnits(
  actor: Actor,
  rawInput: unknown,
  deps?: Pick<StaffCommandDeps, "db" | "logger" | "clock">,
): Promise<Result<{ ok: true }, StaffAuthError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err({ code: "UNAUTHORIZED", message: authz.error.message });
  }

  const parsed = updateStaffRoleAndUnitsSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Dados inválidos para atualização de papel/unidades.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const { staffId, role, unitIds } = parsed.data;
  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;
  const clock = deps?.clock ?? systemClock;
  const uniqueUnitIds = Array.from(new Set(unitIds));
  const now = clock.now();

  const txResult = await db.transaction(async (tx): Promise<Result<{ ok: true }, StaffAuthError>> => {
    // Lock all active admins with FOR UPDATE so concurrent demotions cannot leave 0 active admins
    const lockedAdmins = await tx
      .select({ id: staffUser.id })
      .from(staffUser)
      .where(and(eq(staffUser.role, "admin"), eq(staffUser.active, true)))
      .for("update");

    const [target] = await tx
      .select({ id: staffUser.id, role: staffUser.role, active: staffUser.active })
      .from(staffUser)
      .where(eq(staffUser.id, staffId))
      .for("update");

    if (!target) {
      return err({ code: "INVALID_INPUT", message: "Colaborador não encontrado." });
    }

    // AC-3: Nobody changes their own role
    if (actor.realm === "staff" && actor.id === staffId && target.role !== role) {
      return err({
        code: "INVALID_INPUT",
        message: "Você não pode alterar o próprio papel.",
      });
    }

    // AC-3: Cannot demote the last active admin
    if (target.role === "admin" && target.active && role !== "admin") {
      if (lockedAdmins.length <= 1) {
        return err({
          code: "INVALID_INPUT",
          message: "Não é possível rebaixar o último administrador ativo.",
        });
      }
    }

    await tx
      .update(staffUser)
      .set({ role, updatedAt: now })
      .where(eq(staffUser.id, staffId));

    await tx.delete(staffUnit).where(eq(staffUnit.staffId, staffId));

    if (uniqueUnitIds.length > 0 && role !== "admin") {
      await tx.insert(staffUnit).values(
        uniqueUnitIds.map((unitId) => ({
          staffId,
          unitId,
        })),
      );
    }

    // AC-5: Revoke all sessions of the affected user inside the same transaction
    await tx.delete(staffSession).where(eq(staffSession.userId, staffId));

    await recordAudit(tx, {
      actor: {
        id: actor.realm === "staff" ? actor.id : null,
        role: actor.realm === "staff" ? actor.role : "admin",
      },
      action: "staff.role_units_updated",
      entityType: "staff_user",
      entityId: staffId,
      payload: {
        previousRole: target.role,
        newRole: role,
        unitCount: role === "admin" ? 0 : uniqueUnitIds.length,
      },
    });

    return ok({ ok: true });
  });

  if (isOk(txResult)) {
    log.info(
      { action: "staff.role_units_updated", targetId: staffId },
      "Staff role/units updated and sessions revoked",
    );
  }

  return txResult;
}

export async function resendStaffInvitation(
  actor: Actor,
  invitationId: string,
  deps?: StaffCommandDeps,
): Promise<Result<{ invitationId: string; inviteUrl: string }, StaffAuthError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err({ code: "UNAUTHORIZED", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;

  const [existing] = await db
    .select()
    .from(staffInvitation)
    .where(
      and(
        eq(staffInvitation.id, invitationId),
        isNull(staffInvitation.acceptedAt),
        isNull(staffInvitation.revokedAt),
      ),
    )
    .limit(1);

  if (!existing) {
    return err({
      code: "INVALID_INVITATION",
      message: GENERIC_INVITATION_ERROR,
    });
  }

  await db
    .update(staffInvitation)
    .set({ revokedAt: clock.now() })
    .where(eq(staffInvitation.id, existing.id));

  const recreated = await createStaffInvitation(
    actor,
    {
      email: existing.email,
      role: existing.role,
      unitIds: existing.unitIds,
    },
    deps,
  );

  if (isErr(recreated)) {
    return recreated;
  }

  return ok({
    invitationId: recreated.value.invitationId,
    inviteUrl: recreated.value.inviteUrl,
  });
}

export async function setActiveAdminUnit(
  actor: StaffActor,
  rawInput: unknown,
): Promise<Result<{ unitId: string }, StaffAuthError>> {
  const parsed = selectAdminUnitSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Unidade inválida." });
  }

  const { unitId } = parsed.data;
  if (unitId === "all") {
    if (!actor.isAdmin) {
      return err({ code: "UNAUTHORIZED", message: "Acesso negado." });
    }
  } else if (!actor.isAdmin && !actor.unitIds.includes(unitId)) {
    return err({ code: "UNAUTHORIZED", message: "Unidade não autorizada." });
  }

  const env = getEnv();
  const cookieStore = await nextCookies();
  cookieStore.set(ADMIN_UNIT_COOKIE_NAME, unitId, {
    httpOnly: true,
    sameSite: "lax",
    secure:
      env.NODE_ENV === "production" &&
      env.NEXT_PUBLIC_APP_URL.startsWith("https://"),
    path: "/admin",
  });

  return ok({ unitId });
}

export async function changeOwnStaffPassword(
  actor: StaffActor,
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<Result<{ message: string }, StaffAuthError>> {
  const parsed = changeOwnStaffPasswordSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique os campos informados.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getStaffAuth();
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());
  const staffSecret = resolveStaffSecret(deps);
  const lockoutKey = `staff_login:${pseudonymize(actor.email, staffSecret, "staff-lockout")}`;

  const lockStatus = await peekRateLimit(
    lockoutKey,
    {
      limit: STAFF_LOGIN_LOCKOUT_LIMIT,
      windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
    },
    { db, clock },
  );
  if (!lockStatus.allowed) {
    return err({
      code: "LOCKED_OUT",
      message: GENERIC_STAFF_LOGIN_ERROR,
    });
  }

  try {
    await auth.api.changePassword({
      headers: reqHeaders,
      body: {
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
        revokeOtherSessions: true,
      },
    });

    await resetRateLimit(lockoutKey, { db });

    await safeAudit(db, log, {
      actor: { id: actor.id, role: actor.role },
      action: "staff.password_changed",
      entityType: "staff_user",
      entityId: actor.id,
      payload: { revokedOtherSessions: true },
    });

    return ok({
      message: "Senha alterada com sucesso. Outras sessões foram encerradas.",
    });
  } catch {
    await consume(
      lockoutKey,
      {
        limit: STAFF_LOGIN_LOCKOUT_LIMIT,
        windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
      },
      { db, clock },
    );
    return err({
      code: "INVALID_CREDENTIALS",
      message: "Senha atual incorreta.",
    });
  }
}

export async function regenerateOwnBackupCodes(
  actor: StaffActor,
  rawInput: unknown,
  deps?: StaffCommandDeps,
): Promise<Result<{ backupCodes: string[] }, StaffAuthError>> {
  const parsed = regenerateBackupCodesSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Informe sua senha atual.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getStaffAuth();
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());
  const staffSecret = resolveStaffSecret(deps);
  const lockoutKey = `staff_login:${pseudonymize(actor.email, staffSecret, "staff-lockout")}`;

  const lockStatus = await peekRateLimit(
    lockoutKey,
    {
      limit: STAFF_LOGIN_LOCKOUT_LIMIT,
      windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
    },
    { db, clock },
  );
  if (!lockStatus.allowed) {
    return err({
      code: "LOCKED_OUT",
      message: GENERIC_STAFF_LOGIN_ERROR,
    });
  }

  try {
    const res = await auth.api.generateBackupCodes({
      headers: reqHeaders,
      body: {
        password: parsed.data.currentPassword,
      },
    });

    await resetRateLimit(lockoutKey, { db });

    await safeAudit(db, log, {
      actor: { id: actor.id, role: actor.role },
      action: "staff.2fa_backup_regenerated",
      entityType: "staff_user",
      entityId: actor.id,
      payload: { count: res.backupCodes.length },
    });

    return ok({ backupCodes: res.backupCodes });
  } catch {
    await consume(
      lockoutKey,
      {
        limit: STAFF_LOGIN_LOCKOUT_LIMIT,
        windowSeconds: STAFF_LOGIN_LOCKOUT_WINDOW_SECONDS,
      },
      { db, clock },
    );
    return err({
      code: "INVALID_CREDENTIALS",
      message: "Senha atual incorreta.",
    });
  }
}

export async function revokeOtherOwnStaffSessions(
  actor: StaffActor,
  deps?: StaffCommandDeps,
): Promise<Result<{ message: string }, StaffAuthError>> {
  const auth = deps?.auth ?? getStaffAuth();
  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  try {
    await auth.api.revokeOtherSessions({ headers: reqHeaders });

    await safeAudit(db, log, {
      actor: { id: actor.id, role: actor.role },
      action: "staff.other_sessions_revoked",
      entityType: "staff_user",
      entityId: actor.id,
      payload: { realm: "staff" },
    });

    return ok({ message: "Outras sessões encerradas com sucesso." });
  } catch {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível encerrar as outras sessões.",
    });
  }
}
