import "server-only";
import { eq } from "drizzle-orm";
import { headers as nextHeaders } from "next/headers";
import type { Logger } from "pino";
import { CUSTOMER_AUTH_BASE_PATH } from "@/lib/auth-constants";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { err, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { recordConsent } from "@/modules/privacy/commands";
import { getSetting } from "@/modules/settings/queries";
import {
  getCustomerAuth,
  type CustomerAuthInstance,
} from "./customer-auth";
import { customerSession, customerUser } from "./schema";
import {
  customerForgotPasswordSchema,
  customerResetPasswordSchema,
  customerSignInSchema,
  customerSignUpSchema,
  customerVerifyEmailSchema,
  NORMALIZED_FORGOT_PASSWORD_MESSAGE,
  NORMALIZED_SIGNUP_MESSAGE,
  type CustomerAuthError,
  type CustomerFieldErrors,
} from "./dto";
import { getCustomerActor } from "./queries";

export interface IdentityCommandDeps {
  auth?: CustomerAuthInstance;
  db?: DbExecutor;
  headers?: Headers;
  clock?: Clock;
  logger?: Logger;
  recordConsent?: typeof recordConsent;
}

const ALLOWLISTED_CUSTOMER_ROUTES: ReadonlySet<string> = new Set([
  "GET /get-session",
  "POST /sign-out",
  "GET /verify-email",
]);

function normalizeSubpath(pathname: string): string | null {
  if (!pathname.startsWith(CUSTOMER_AUTH_BASE_PATH)) {
    return null;
  }
  const rest = pathname.slice(CUSTOMER_AUTH_BASE_PATH.length);
  const trimmed = rest.endsWith("/") && rest.length > 1 ? rest.slice(0, -1) : rest;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/**
 * Allowlisted HTTP handler for `/api/auth/customer/[...all]` (F1-03 AC-3b).
 * Blocks direct sign-up / password-reset endpoints so anti-enumeration is enforced
 * exclusively through Server Actions.
 */
export async function handleCustomerAuthRequest(
  request: Request,
  deps?: { auth?: CustomerAuthInstance },
): Promise<Response> {
  const url = new URL(request.url);
  const subpath = normalizeSubpath(url.pathname);
  const routeKey = subpath ? `${request.method.toUpperCase()} ${subpath}` : "";

  if (!ALLOWLISTED_CUSTOMER_ROUTES.has(routeKey)) {
    return Response.json(
      { error: "Not found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const auth = deps?.auth ?? getCustomerAuth();
  const response = await auth.handler(request);
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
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
  if (!error || typeof error !== "object") {
    return undefined;
  }
  const body = (error as { body?: { code?: unknown } }).body;
  if (body && typeof body.code === "string") {
    return body.code;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

async function safeRecordAudit(
  db: DbExecutor,
  log: Logger,
  input: Parameters<typeof recordAudit>[1],
): Promise<void> {
  try {
    await recordAudit(db, input);
  } catch {
    log.error(
      { action: input.action, entityType: input.entityType },
      "Failed to record identity audit log",
    );
  }
}

export async function signUpCustomer(
  rawInput: unknown,
  deps?: IdentityCommandDeps,
): Promise<Result<{ message: string }, CustomerAuthError>> {
  const parsed = customerSignUpSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique os campos destacados.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getCustomerAuth();
  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;

  try {
    const response = await auth.api.signUpEmail({
      body: {
        name: parsed.data.name,
        email: parsed.data.email,
        password: parsed.data.password,
        ...(parsed.data.phone ? { phone: parsed.data.phone } : {}),
      },
    });

    if (response?.user?.id) {
      const now = (deps?.clock ?? systemClock).now();
      const userId = response.user.id;
      const writeConsentFn = deps?.recordConsent ?? recordConsent;
      const writeConsents = async (exec: DbExecutor) => {
        const [termsVersion, privacyVersion] = await Promise.all([
          getSetting("legal.termsVersion", { fresh: true, db: exec }),
          getSetting("legal.privacyVersion", { fresh: true, db: exec }),
        ]);

        await exec
          .update(customerUser)
          .set({
            termsVersion,
            privacyVersion,
            acceptedAt: now,
          })
          .where(eq(customerUser.id, userId));

        await writeConsentFn(exec, {
          subjectType: "customer",
          subjectRef: userId,
          purpose: "terms",
          granted: true,
          documentVersion: termsVersion,
        });
        await writeConsentFn(exec, {
          subjectType: "customer",
          subjectRef: userId,
          purpose: "privacy",
          granted: true,
          documentVersion: privacyVersion,
        });
        await writeConsentFn(exec, {
          subjectType: "customer",
          subjectRef: userId,
          purpose: "marketing_email",
          granted: parsed.data.marketingEmail,
          documentVersion: privacyVersion,
        });

        await safeRecordAudit(exec, log, {
          actor: { id: userId, role: "customer" },
          action: "customer.signup",
          entityType: "customer_user",
          entityId: userId,
          payload: {
            realm: "customer",
            termsVersion,
            privacyVersion,
          },
        });
      };

      try {
        if ("transaction" in db && typeof db.transaction === "function") {
          await db.transaction(async (tx) => writeConsents(tx));
        } else {
          await writeConsents(db);
        }
      } catch (consentError) {
        // Compensation: remove created user so no account exists without recorded consent
        try {
          await db.delete(customerUser).where(eq(customerUser.id, userId));
        } catch {
          log.error(
            {
              action: "customer.signup",
              compensation: "delete_customer_user_failed",
            },
            "Failed to compensate customer user after consent write failure",
          );
        }
        throw consentError;
      }
    }
  } catch (error) {
    const code = getApiErrorCode(error);
    // Swallow duplicate email / already exists errors to prevent account enumeration (AC-3)
    if (
      code !== "USER_ALREADY_EXISTS" &&
      code !== "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"
    ) {
      log.warn(
        { action: "customer.signup", errorCode: code ?? "UNKNOWN" },
        "Customer sign-up returned non-duplicate error",
      );
    }
  }

  return ok({ message: NORMALIZED_SIGNUP_MESSAGE });
}

export async function signInCustomer(
  rawInput: unknown,
  deps?: IdentityCommandDeps,
): Promise<Result<{ userId: string }, CustomerAuthError>> {
  const parsed = customerSignInSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique os campos destacados.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getCustomerAuth();
  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  try {
    const response = await auth.api.signInEmail({
      headers: reqHeaders,
      body: {
        email: parsed.data.email,
        password: parsed.data.password,
      },
    });

    const userId = response.user.id;
    const [userRow] = await db
      .select({
        acceptedAt: customerUser.acceptedAt,
        anonymizedAt: customerUser.anonymizedAt,
      })
      .from(customerUser)
      .where(eq(customerUser.id, userId))
      .limit(1);

    if (!userRow?.acceptedAt || userRow.anonymizedAt) {
      await db
        .delete(customerSession)
        .where(eq(customerSession.userId, userId))
        .catch(() => undefined);
      log.info(
        { action: "customer.login", outcome: "missing_consent" },
        "Customer sign-in blocked: consent not recorded",
      );
      return err({
        code: "INVALID_CREDENTIALS",
        message: "E-mail ou senha inválidos.",
      });
    }

    await safeRecordAudit(db, log, {
      actor: { id: userId, role: "customer" },
      action: "customer.login",
      entityType: "customer_user",
      entityId: userId,
      payload: { realm: "customer" },
    });

    return ok({ userId });
  } catch (error) {
    const code = getApiErrorCode(error);
    if (code === "EMAIL_NOT_VERIFIED") {
      log.info(
        { action: "customer.login", outcome: "email_not_verified" },
        "Customer sign-in blocked: email not verified",
      );
      return err({
        code: "EMAIL_NOT_VERIFIED",
        message:
          "Confirme seu e-mail antes de entrar. Verifique sua caixa de entrada ou spam.",
      });
    }

    log.info(
      { action: "customer.login", outcome: "invalid_credentials" },
      "Customer sign-in failed",
    );
    return err({
      code: "INVALID_CREDENTIALS",
      message: "E-mail ou senha inválidos.",
    });
  }
}

export async function signOutCustomer(
  deps?: IdentityCommandDeps,
): Promise<Result<{ ok: true }, CustomerAuthError>> {
  const auth = deps?.auth ?? getCustomerAuth();
  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;
  const reqHeaders = deps?.headers ?? (await nextHeaders());

  const actor = await getCustomerActor({ auth, headers: reqHeaders, db });

  try {
    await auth.api.signOut({
      headers: reqHeaders,
    });

    if (actor) {
      await safeRecordAudit(db, log, {
        actor: { id: actor.id, role: "customer" },
        action: "customer.logout",
        entityType: "customer_user",
        entityId: actor.id,
        payload: { realm: "customer" },
      });
    }

    return ok({ ok: true });
  } catch (error) {
    log.warn(
      {
        action: "customer.logout",
        errorCode: getApiErrorCode(error) ?? "UNKNOWN",
      },
      "Customer sign-out failed",
    );
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível encerrar sua sessão. Tente novamente.",
    });
  }
}

export async function requestCustomerPasswordReset(
  rawInput: unknown,
  deps?: IdentityCommandDeps,
): Promise<Result<{ message: string }, CustomerAuthError>> {
  const parsed = customerForgotPasswordSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique o e-mail informado.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getCustomerAuth();
  const log = deps?.logger ?? defaultLogger;

  try {
    await auth.api.requestPasswordReset({
      body: {
        email: parsed.data.email,
      },
    });
  } catch (error) {
    log.info(
      {
        action: "customer.password_reset_request",
        errorCode: getApiErrorCode(error) ?? "UNKNOWN",
      },
      "Customer password reset request completed",
    );
  }

  return ok({ message: NORMALIZED_FORGOT_PASSWORD_MESSAGE });
}

export async function resetCustomerPassword(
  rawInput: unknown,
  deps?: IdentityCommandDeps,
): Promise<Result<{ message: string }, CustomerAuthError>> {
  const parsed = customerResetPasswordSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Verifique os campos informados.",
      fieldErrors: toFieldErrors(parsed.error.issues),
    });
  }

  const auth = deps?.auth ?? getCustomerAuth();
  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;

  try {
    await auth.api.resetPassword({
      body: {
        token: parsed.data.token,
        newPassword: parsed.data.newPassword,
      },
    });

    await safeRecordAudit(db, log, {
      actor: { id: null, role: "customer" },
      action: "customer.password_reset",
      entityType: "customer_user",
      entityId: null,
      payload: { realm: "customer" },
    });

    return ok({
      message: "Senha redefinida com sucesso. Faça login com sua nova senha.",
    });
  } catch (error) {
    log.info(
      {
        action: "customer.password_reset",
        errorCode: getApiErrorCode(error) ?? "INVALID_TOKEN",
      },
      "Customer password reset rejected",
    );
    return err({
      code: "INVALID_TOKEN",
      message:
        "Este link de redefinição é inválido ou já expirou. Solicite um novo link.",
    });
  }
}

export async function verifyCustomerEmail(
  rawInput: unknown,
  deps?: IdentityCommandDeps,
): Promise<Result<{ message: string }, CustomerAuthError>> {
  const parsed = customerVerifyEmailSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_TOKEN",
      message: "Link de verificação inválido ou incompleto.",
    });
  }

  const auth = deps?.auth ?? getCustomerAuth();
  const db = deps?.db ?? getDb();
  const log = deps?.logger ?? defaultLogger;

  try {
    const result = await auth.api.verifyEmail({
      query: {
        token: parsed.data.token,
      },
    });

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
    await safeRecordAudit(db, log, {
      actor: { id: userId, role: "customer" },
      action: "customer.email_verified",
      entityType: "customer_user",
      entityId: userId,
      payload: { realm: "customer" },
    });

    return ok({
      message: "E-mail confirmado com sucesso! Agora você já pode entrar na sua conta.",
    });
  } catch (error) {
    log.info(
      {
        action: "customer.email_verified",
        errorCode: getApiErrorCode(error) ?? "INVALID_TOKEN",
      },
      "Customer email verification rejected",
    );
    return err({
      code: "INVALID_TOKEN",
      message:
        "Este link de verificação é inválido ou já expirou. Tente cadastrar-se novamente ou solicite um novo link.",
    });
  }
}

export {
  acceptStaffInvitation,
  changeOwnStaffPassword,
  confirmStaffTotpSetup,
  createStaffInvitation,
  deactivateStaffUser,
  handleStaffAuthRequest,
  reactivateStaffUser,
  regenerateOwnBackupCodes,
  requestStaffPasswordReset,
  resendStaffInvitation,
  resetStaffPassword,
  revokeOtherOwnStaffSessions,
  revokeStaffInvitation,
  revokeStaffSessions,
  setActiveAdminUnit,
  signInStaff,
  signOutStaff,
  startStaffTotpSetup,
  updateStaffRoleAndUnits,
  verifyStaffTwoFactor,
  type StaffCommandDeps,
} from "./staff-commands";

export {
  hashRateLimitKeyPart,
  withCustomerAction,
  withPublicAction,
  withStaffAction,
  type ActionError,
  type ActionResult,
  type PublicActionRateLimitConfig,
  type WithCustomerActionOptions,
  type WithPublicActionOptions,
  type WithStaffActionOptions,
} from "./action-wrappers";

export {
  changeCustomerPassword,
  createCustomerAddress,
  customerIdentityEraser,
  deleteCustomerAddress,
  revokeCustomerSessionById,
  updateCustomerAddress,
  updateCustomerProfile,
  verifyCustomerCurrentPassword,
} from "./customer-account-commands";

export { parseCustomerAuthEnv } from "./env";
