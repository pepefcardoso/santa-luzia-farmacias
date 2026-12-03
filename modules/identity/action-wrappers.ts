import "server-only";
import { createHash } from "node:crypto";
import { headers as nextHeaders } from "next/headers";
import type { Logger } from "pino";
import type { z } from "zod";
import { INTERNAL_CLIENT_IP_HEADER } from "@/lib/auth-constants";
import { getClientIpFromHeaders, rateLimitIpKey } from "@/lib/client-ip";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import type { AppDatabase } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { consume } from "@/lib/rate-limit";
import { err, isErr, isOk, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import type { CustomerActor, CustomerFieldErrors, StaffActor } from "./dto";
import { SENSITIVE_ACTIONS, type Action } from "./permissions";
import { authorize } from "./policies";
import {
  getCustomerActor,
  getStaffSessionState,
  type GetCustomerActorDeps,
  type GetStaffActorDeps,
} from "./queries";

export interface ActionError {
  code: string;
  message: string;
  retryAfterSeconds?: number;
  fieldErrors?: CustomerFieldErrors;
}

export type ActionResult<T> = Result<T, ActionError>;

function isNextNavigationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const digest = (error as { digest?: unknown }).digest;
  return (
    typeof digest === "string" &&
    (digest.startsWith("NEXT_REDIRECT") || digest.startsWith("NEXT_NOT_FOUND"))
  );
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

function extractRawInput(
  args: unknown[],
  options?: { preserveFiles?: boolean },
): unknown {
  if (args.length === 0) return {};
  const candidate = args.length >= 2 && args[1] instanceof FormData ? args[1] : args[0];
  if (candidate instanceof FormData) {
    const obj: Record<string, unknown> = {};
    for (const [key, value] of candidate.entries()) {
      if (typeof value === "string") {
        obj[key] = value;
      } else if (options?.preserveFiles) {
        if (value.size === 0 && value.name === "") {
          continue;
        }
        const existing = obj[key];
        if (Array.isArray(existing)) {
          existing.push(value);
        } else if (existing !== undefined) {
          obj[key] = [existing, value];
        } else {
          obj[key] = [value];
        }
      } else {
        obj[key] = value.name;
      }
    }
    return obj;
  }
  return candidate;
}

export interface WithStaffActionOptions<TInput, TOutput> {
  getUnitId?: (input: TInput) => string | undefined;
  entityType?: string;
  getEntityId?: (input: TInput, output: TOutput) => string | null;
  audit?: boolean;
  /** Set true for multipart FormData uploads to preserve File objects as File[] instead of filenames. */
  preserveFiles?: boolean;
  deps?: GetStaffActorDeps & {
    db?: AppDatabase;
    logger?: Logger;
  };
}

/**
 * Wraps a staff Server Action: authenticates (rejecting unauthenticated and `needs_2fa_enrollment`),
 * validates with Zod, authorizes (including `unitId`), catches unexpected errors without leaking
 * internals, and audits sensitive actions (F1-05 AC-3, AC-4, AC-6).
 */
export function withStaffAction<TSchema extends z.ZodType, TOutput>(
  action: Action,
  schema: TSchema,
  handler: (ctx: {
    actor: StaffActor;
    input: z.infer<TSchema>;
  }) => Promise<ActionResult<TOutput>>,
  options?: WithStaffActionOptions<z.infer<TSchema>, TOutput>,
) {
  return async (...args: unknown[]): Promise<ActionResult<TOutput>> => {
    const log = options?.deps?.logger ?? defaultLogger;

    const state = await getStaffSessionState(options?.deps);
    if (state.status === "unauthenticated") {
      return err({
        code: "UNAUTHENTICATED",
        message: "Sessão expirada. Faça login novamente.",
      });
    }

    if (state.status === "needs_2fa_enrollment") {
      return err({
        code: "FORBIDDEN",
        message: "Configure a autenticação em dois fatores (2FA) para continuar.",
      });
    }

    const rawInput = extractRawInput(args, {
      preserveFiles: options?.preserveFiles,
    });
    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      return err({
        code: "INVALID_INPUT",
        message: "Verifique os campos destacados.",
        fieldErrors: toFieldErrors(parsed.error.issues),
      });
    }

    const unitId = options?.getUnitId?.(parsed.data);
    const authz = authorize(state.actor, action, { unitId });
    if (isErr(authz)) {
      return err({
        code: authz.error.code,
        message: authz.error.message,
      });
    }

    try {
      const result = await handler({
        actor: state.actor,
        input: parsed.data,
      });

      const shouldAudit =
        options?.audit === true ||
        (options?.audit !== false && SENSITIVE_ACTIONS.has(action));

      if (shouldAudit && isOk(result)) {
        const db = options?.deps?.db ?? getDb();
        try {
          await recordAudit(db, {
            actor: { id: state.actor.id, role: state.actor.role },
            action,
            entityType: options?.entityType ?? "staff_action",
            entityId: options?.getEntityId?.(parsed.data, result.value) ?? null,
            unitId: unitId ?? null,
            payload: { realm: "staff" },
          });
        } catch {
          log.error({ action }, "Failed to record audit for staff action");
        }
      }

      return result;
    } catch (error) {
      if (isNextNavigationError(error)) {
        throw error;
      }
      log.error(
        { action, actorId: state.actor.id },
        "Unhandled exception in staff action",
      );
      return err({
        code: "INTERNAL_ERROR",
        message: "Ocorreu um erro inesperado. Tente novamente.",
      });
    }
  };
}

export interface WithCustomerActionOptions {
  deps?: GetCustomerActorDeps & {
    logger?: Logger;
  };
}

/**
 * Wraps an authenticated customer Server Action: resolves CustomerActor, validates with Zod,
 * and normalizes unexpected errors without leaking stack/internals (F1-05).
 */
export function withCustomerAction<TSchema extends z.ZodType, TOutput>(
  schema: TSchema,
  handler: (ctx: {
    actor: CustomerActor;
    input: z.infer<TSchema>;
  }) => Promise<ActionResult<TOutput>>,
  options?: WithCustomerActionOptions,
) {
  return async (...args: unknown[]): Promise<ActionResult<TOutput>> => {
    const log = options?.deps?.logger ?? defaultLogger;

    const actor = await getCustomerActor(options?.deps);
    if (!actor) {
      return err({
        code: "UNAUTHENTICATED",
        message: "Faça login para continuar.",
      });
    }

    const rawInput = extractRawInput(args);
    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      return err({
        code: "INVALID_INPUT",
        message: "Verifique os campos destacados.",
        fieldErrors: toFieldErrors(parsed.error.issues),
      });
    }

    try {
      return await handler({ actor, input: parsed.data });
    } catch (error) {
      if (isNextNavigationError(error)) {
        throw error;
      }
      log.error(
        { actorId: actor.id },
        "Unhandled exception in customer action",
      );
      return err({
        code: "INTERNAL_ERROR",
        message: "Ocorreu um erro inesperado. Tente novamente.",
      });
    }
  };
}

export interface PublicActionRateLimitConfig<TInput> {
  key: string | ((ctx: { input: TInput; clientIp: string }) => string);
  limit: number;
  windowSeconds: number;
}

export interface WithPublicActionOptions<TInput> {
  rateLimit?: PublicActionRateLimitConfig<TInput>;
  deps?: {
    db?: AppDatabase;
    clock?: Clock;
    logger?: Logger;
    clientIp?: string;
    headers?: Headers;
  };
}

export function hashRateLimitKeyPart(value: string): string {
  return createHash("sha256")
    .update(value.trim().toLowerCase())
    .digest("hex")
    .slice(0, 24);
}

/**
 * Wraps an anonymous/public Server Action (login, signup, password reset, invite acceptance):
 * validates with Zod, applies optional PostgreSQL `consume` rate limit (fail-closed),
 * and normalizes errors without exposing internal details (F1-05 / F1-06).
 */
export function withPublicAction<TSchema extends z.ZodType, TOutput>(
  schema: TSchema,
  handler: (ctx: {
    input: z.infer<TSchema>;
  }) => Promise<ActionResult<TOutput>>,
  options?: WithPublicActionOptions<z.infer<TSchema>>,
) {
  return async (...args: unknown[]): Promise<ActionResult<TOutput>> => {
    const log = options?.deps?.logger ?? defaultLogger;

    const rawInput = extractRawInput(args);
    const parsed = schema.safeParse(rawInput);
    if (!parsed.success) {
      return err({
        code: "INVALID_INPUT",
        message: "Verifique os campos destacados.",
        fieldErrors: toFieldErrors(parsed.error.issues),
      });
    }

    if (options?.rateLimit) {
      try {
        const reqHeaders = options.deps?.headers ?? (await nextHeaders());
        const rawClientIp =
          options.deps?.clientIp ??
          reqHeaders.get(INTERNAL_CLIENT_IP_HEADER) ??
          getClientIpFromHeaders(reqHeaders);
        const clientIp = rateLimitIpKey(rawClientIp);
        const rlKey =
          typeof options.rateLimit.key === "function"
            ? options.rateLimit.key({ input: parsed.data, clientIp })
            : options.rateLimit.key;
        const clock = options.deps?.clock ?? systemClock;
        const rl = await consume(
          rlKey,
          {
            limit: options.rateLimit.limit,
            windowSeconds: options.rateLimit.windowSeconds,
          },
          {
            db: options.deps?.db,
            clock,
          },
        );
        if (!rl.allowed) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((rl.resetAt.getTime() - clock.now().getTime()) / 1_000),
          );
          return err({
            code: "RATE_LIMITED",
            message:
              "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
            retryAfterSeconds,
          });
        }
      } catch {
        // Fail closed when rate-limit backend is unavailable (F1-05 AC-9)
        log.error("Rate limit check failed; denying public action (fail-closed)");
        return err({
          code: "RATE_LIMITED",
          message:
            "Serviço temporariamente indisponível. Tente novamente em instantes.",
        });
      }
    }

    try {
      return await handler({ input: parsed.data });
    } catch (error) {
      if (isNextNavigationError(error)) {
        throw error;
      }
      log.error("Unhandled exception in public action");
      return err({
        code: "INTERNAL_ERROR",
        message: "Ocorreu um erro inesperado. Tente novamente.",
      });
    }
  };
}

export { ok, err };
