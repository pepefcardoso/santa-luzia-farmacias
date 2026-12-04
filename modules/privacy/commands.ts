import "server-only";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import type { AppDatabase, DbExecutor } from "@/lib/db/types";
import { pseudonymize } from "@/lib/pseudonym";
import { consume, peekRateLimit, resetRateLimit } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import type { CustomerActor } from "@/modules/identity/dto";
import { authorize } from "@/modules/identity/queries";
import { getSetting } from "@/modules/settings/queries";
import {
  deleteCustomerAccountSchema,
  submitPrivacyRequestSchema,
  updateMarketingConsentSchema,
  type CanEraseCustomerHook,
  type ConsentPurpose,
  type PrivacyEraser,
  type PrivacyError,
  type PrivacyRequestDto,
} from "./dto";
import { consent, privacyRequest } from "./schema";

export async function recordConsent(
  exec: DbExecutor,
  input: {
    subjectType: "customer" | "guest";
    subjectRef: string;
    purpose: ConsentPurpose;
    granted: boolean;
    documentVersion: string;
  },
): Promise<void> {
  await exec.insert(consent).values({
    subjectType: input.subjectType,
    subjectRef: input.subjectRef,
    purpose: input.purpose,
    granted: input.granted,
    documentVersion: input.documentVersion,
  });
}

export async function updateMarketingConsent(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: { db?: AppDatabase },
): Promise<Result<{ granted: boolean }, PrivacyError>> {
  const authz = authorize(actor, "privacy.request_submit", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const parsed = updateMarketingConsentSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Opção inválida." });
  }

  const db = deps?.db ?? getDb();
  await db.transaction(async (tx) => {
    const privacyVersion = await getSetting("legal.privacyVersion", {
      fresh: true,
      db: tx,
    });
    await recordConsent(tx, {
      subjectType: "customer",
      subjectRef: actor.id,
      purpose: "marketing_email",
      granted: parsed.data.granted,
      documentVersion: privacyVersion,
    });
    await recordAudit(tx, {
      actor: { id: actor.id, role: "customer" },
      action: "privacy.consent_updated",
      entityType: "consent",
      entityId: actor.id,
      payload: {
        purpose: "marketing_email",
        granted: parsed.data.granted,
        version: privacyVersion,
      },
    });
  });

  return ok({ granted: parsed.data.granted });
}

export async function submitPrivacyRequest(
  actor: CustomerActor,
  rawInput: unknown,
  deps?: { db?: AppDatabase; secret?: string },
): Promise<Result<PrivacyRequestDto, PrivacyError>> {
  const authz = authorize(actor, "privacy.request_submit", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const parsed = submitPrivacyRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Tipo de solicitação inválido." });
  }

  const db = deps?.db ?? getDb();
  const [created] = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(privacyRequest)
      .values({
        customerId: actor.id,
        contactEmail: actor.email,
        type: parsed.data.type,
        status: "open",
      })
      .returning();

    const row = rows[0];
    if (row) {
      await recordAudit(tx, {
        actor: { id: actor.id, role: "customer" },
        action: "privacy.request_submitted",
        entityType: "privacy_request",
        entityId: row.id,
        payload: { type: parsed.data.type },
      });
    }
    return rows;
  });

  if (!created) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível registrar a solicitação.",
    });
  }

  return ok({
    id: created.id,
    type: created.type,
    status: created.status,
    requestedAt: created.requestedAt.toISOString(),
    processedAt: null,
  });
}

export interface ExecuteCustomerErasureDeps {
  db?: AppDatabase;
  clock?: Clock;
  pseudonymSecret: string;
  verifyPassword: (customerId: string, password: string) => Promise<boolean>;
  canErase: CanEraseCustomerHook;
  erasers: readonly PrivacyEraser[];
}

/**
 * Self-service LGPD account erasure (F1-08 AC-4 & AC-6):
 * - Step-up password verification with rate limit (5 failures / 15 min per customer)
 * - Runs all domain erasers + records completed `privacy_request` (with HMAC-pseudonymized email, never raw email)
 *   + records PII-free `audit_log` inside a single transaction.
 */
export async function executeCustomerErasure(
  actor: CustomerActor,
  rawInput: unknown,
  deps: ExecuteCustomerErasureDeps,
): Promise<Result<{ requestId: string }, PrivacyError>> {
  const authz = authorize(actor, "privacy.request_submit", {
    ownerId: actor.id,
  });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const parsed = deleteCustomerAccountSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message:
        parsed.error.issues[0]?.message ??
        "Verifique sua senha e a confirmação.",
    });
  }

  const db = deps.db ?? getDb();
  const clock = deps.clock ?? systemClock;
  const lockoutKey = `cust_erasure:${pseudonymize(actor.id, deps.pseudonymSecret, "customer-erasure-stepup")}`;

  const lockStatus = await peekRateLimit(
    lockoutKey,
    { limit: 5, windowSeconds: 900 },
    { db, clock },
  );
  if (!lockStatus.allowed) {
    return err({
      code: "RATE_LIMITED",
      message: "Muitas tentativas inválidas. Aguarde alguns minutos.",
    });
  }

  const validPassword = await deps.verifyPassword(
    actor.id,
    parsed.data.currentPassword,
  );
  if (!validPassword) {
    await consume(lockoutKey, { limit: 5, windowSeconds: 900 }, { db, clock });
    return err({
      code: "INVALID_CREDENTIALS",
      message: "Senha atual incorreta.",
    });
  }

  const eligibility = await deps.canErase(db, actor.id);
  if (!eligibility.allowed) {
    return err({
      code: "ERASURE_BLOCKED",
      message:
        eligibility.reason ??
        "Não é possível excluir sua conta enquanto houver pedidos em aberto.",
    });
  }

  const now = clock.now();
  const emailPseudonym = `hmac:${pseudonymize(actor.email, deps.pseudonymSecret, "privacy-erasure")}`;

  const requestId = await db.transaction(async (tx) => {
    for (const eraser of deps.erasers) {
      await eraser.eraseCustomerData(tx, actor.id, now);
    }

    const [reqRow] = await tx
      .insert(privacyRequest)
      .values({
        customerId: actor.id,
        contactEmail: emailPseudonym,
        type: "erasure",
        status: "done",
        requestedAt: now,
        processedBy: "self-service",
        processedAt: now,
        notes: "Self-service anonymization completed",
      })
      .returning({ id: privacyRequest.id });

    await recordAudit(tx, {
      actor: { id: actor.id, role: "customer" },
      action: "privacy.account_erased",
      entityType: "customer_user",
      entityId: actor.id,
      payload: {
        requestId: reqRow?.id ?? null,
        domains: deps.erasers.map((e) => e.domain),
      },
    });

    return reqRow!.id;
  });

  await resetRateLimit(lockoutKey, { db });
  return ok({ requestId });
}
