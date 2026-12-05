import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gte, isNull } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import type { AppDatabase, DbExecutor } from "@/lib/db/types";
import { pseudonymize } from "@/lib/pseudonym";
import { consume, peekRateLimit, resetRateLimit } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import type { CustomerActor, StaffActor } from "@/modules/identity/dto";
import { authorize } from "@/modules/identity/queries";
import type { JobQueue } from "@/modules/jobs/dto";
import { enqueuePrivacyEmail } from "@/modules/notifications/commands";
import { getSetting } from "@/modules/settings/queries";
import {
  adminPrivacyProcessSchema,
  adminPrivacyRejectSchema,
  confirmPublicPrivacyRequestSchema,
  deleteCustomerAccountSchema,
  PRIVACY_VERIFY_TOKEN_REGEX,
  PRIVACY_VERIFY_TOKEN_TTL_HOURS,
  PRIVACY_VERIFY_TOKEN_TTL_MS,
  privacyExportPayloadSchema,
  publicPrivacyRequestSchema,
  submitPrivacyRequestSchema,
  updateMarketingConsentSchema,
  type CanEraseCustomerHook,
  type ConsentPurpose,
  type PrivacyEraser,
  type PrivacyError,
  type PrivacyExportPayloadDto,
  type PrivacyRequestDto,
} from "./dto";
import { consent, privacyRequest, type PrivacyRequestRow } from "./schema";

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

export function hashPrivacyVerifyToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

const GENERIC_PUBLIC_PRIVACY_MESSAGE =
  "Se o endereço informado corresponder a registros em nossa base, você receberá um e-mail com o link de confirmação em instantes.";

const GENERIC_VERIFY_TOKEN_ERROR: PrivacyError = {
  code: "INVALID_TOKEN",
  message: "Link de confirmação inválido ou expirado.",
};

/**
 * Public LGPD request for subjects without an account (F3a-07 AC-2, AC-6).
 * Creates a `privacy_request` in `pending_verification`, enqueues `privacy.verify_request`
 * on the Postgres job queue (zero PII, zero token in job payload), and returns a generic response.
 */
export async function submitPublicPrivacyRequest(
  rawInput: unknown,
  deps?: { db?: AppDatabase; clock?: Clock; jobQueue?: JobQueue },
): Promise<Result<{ message: string; requestId: string }, PrivacyError>> {
  const parsed = publicPrivacyRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message:
        parsed.error.issues[0]?.message ??
        "Verifique os dados informados e tente novamente.",
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const normalizedEmail = parsed.data.email.trim().toLowerCase();

  const requestId = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(privacyRequest)
      .values({
        customerId: null,
        contactEmail: normalizedEmail,
        type: parsed.data.type,
        status: "pending_verification",
        verifyTokenHash: null,
        requestedAt: now,
      })
      .returning({ id: privacyRequest.id });

    const id = created!.id;

    await enqueuePrivacyEmail(
      tx,
      {
        template: "privacy.verify_request",
        privacyRequestId: id,
      },
      deps?.jobQueue,
    );

    // AC-6: zero PII in audit_log
    await recordAudit(tx, {
      actor: { id: null, role: "anon" },
      action: "privacy.public_request_submitted",
      entityType: "privacy_request",
      entityId: id,
      payload: { type: parsed.data.type },
    });

    return id;
  });

  return ok({ message: GENERIC_PUBLIC_PRIVACY_MESSAGE, requestId });
}

/**
 * Mints a single-use 32-byte base64url verification token at email send time (ADR-010).
 * Persists ONLY its SHA-256 hex digest in `privacy_request.verify_token_hash`.
 */
export async function mintPrivacyVerifyToken(
  privacyRequestId: string,
  deps?: { db?: DbExecutor },
): Promise<{ rawToken: string; expiresInHours: number } | null> {
  const db = deps?.db ?? getDb();
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashPrivacyVerifyToken(rawToken);

  const updated = await db
    .update(privacyRequest)
    .set({ verifyTokenHash: tokenHash })
    .where(
      and(
        eq(privacyRequest.id, privacyRequestId),
        eq(privacyRequest.status, "pending_verification"),
        isNull(privacyRequest.verifiedAt),
      ),
    )
    .returning({ id: privacyRequest.id });

  if (updated.length === 0) {
    return null;
  }

  return { rawToken, expiresInHours: PRIVACY_VERIFY_TOKEN_TTL_HOURS };
}

/**
 * Confirms a public LGPD request via its single-use verification token (F3a-07 AC-2).
 * Validates regex BEFORE hitting the database, enforces 24h TTL, atomically clears
 * `verify_token_hash` and transitions `pending_verification -> open` so reuse fails.
 */
export async function confirmPublicPrivacyRequest(
  rawInput: unknown,
  deps?: { db?: AppDatabase; clock?: Clock },
): Promise<Result<{ requestId: string; message: string }, PrivacyError>> {
  const parsed = confirmPublicPrivacyRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err(GENERIC_VERIFY_TOKEN_ERROR);
  }

  const rawToken = parsed.data.token;
  if (!PRIVACY_VERIFY_TOKEN_REGEX.test(rawToken)) {
    return err(GENERIC_VERIFY_TOKEN_ERROR);
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const cutoff = new Date(now.getTime() - PRIVACY_VERIFY_TOKEN_TTL_MS);
  const tokenHash = hashPrivacyVerifyToken(rawToken);

  const confirmed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(privacyRequest)
      .set({
        status: "open",
        verifiedAt: now,
        verifyTokenHash: null,
      })
      .where(
        and(
          eq(privacyRequest.verifyTokenHash, tokenHash),
          eq(privacyRequest.status, "pending_verification"),
          isNull(privacyRequest.verifiedAt),
          gte(privacyRequest.requestedAt, cutoff),
        ),
      )
      .returning({ id: privacyRequest.id, type: privacyRequest.type });

    if (!row) {
      return null;
    }

    await recordAudit(tx, {
      actor: { id: null, role: "anon" },
      action: "privacy.public_request_verified",
      entityType: "privacy_request",
      entityId: row.id,
      payload: { type: row.type },
    });

    return row;
  });

  if (!confirmed) {
    return err(GENERIC_VERIFY_TOKEN_ERROR);
  }

  return ok({
    requestId: confirmed.id,
    message:
      "Solicitação confirmada com sucesso. Nossa equipe analisará seu pedido em breve.",
  });
}

export interface AdminPrivacyExportDeps {
  db?: AppDatabase;
  clock?: Clock;
  jobQueue?: JobQueue;
  buildExportPayload: (
    tx: DbExecutor,
    req: PrivacyRequestRow,
    now: Date,
  ) => Promise<unknown>;
}

/**
 * Admin-only LGPD export processing (F3a-07 AC-3, AC-6, AC-7):
 * - Single download: only `open` export requests can be exported; transitions to `done`.
 * - Validates JSON against `privacyExportPayloadSchema`.
 * - Records identity verification in `privacy_request.notes` (no PII).
 * - Enqueues `privacy.request_done` e-mail (no attachment, no PII).
 * - Writes PII-free `audit_log`.
 */
export async function executeAdminPrivacyExport(
  actor: StaffActor,
  rawInput: unknown,
  deps: AdminPrivacyExportDeps,
): Promise<
  Result<
    { requestId: string; filename: string; payload: PrivacyExportPayloadDto },
    PrivacyError
  >
> {
  const authz = authorize(actor, "privacy.request_process");
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const parsed = adminPrivacyProcessSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message:
        parsed.error.issues[0]?.message ?? "Dados da solicitação inválidos.",
    });
  }

  const db = deps.db ?? getDb();
  const clock = deps.clock ?? systemClock;
  const now = clock.now();

  return db.transaction(async (tx) => {
    const [reqRow] = await tx
      .select()
      .from(privacyRequest)
      .where(eq(privacyRequest.id, parsed.data.requestId))
      .limit(1);

    if (!reqRow) {
      return err({ code: "NOT_FOUND", message: "Solicitação não encontrada." });
    }
    if (reqRow.type !== "export") {
      return err({
        code: "INVALID_STATE",
        message: "Esta solicitação não é de exportação.",
      });
    }
    if (reqRow.status !== "open") {
      return err({
        code: "INVALID_STATE",
        message:
          "Esta exportação já foi concluída ou não está aberta para processamento.",
      });
    }

    const rawPayload = await deps.buildExportPayload(tx, reqRow, now);
    const validatedPayload = privacyExportPayloadSchema.parse(rawPayload);

    const verificationNote = `verificado por ${actor.id} via ${parsed.data.verificationMethod}`;

    await tx
      .update(privacyRequest)
      .set({
        status: "done",
        processedBy: actor.id,
        processedAt: now,
        notes: verificationNote,
      })
      .where(eq(privacyRequest.id, reqRow.id));

    await enqueuePrivacyEmail(
      tx,
      {
        template: "privacy.request_done",
        privacyRequestId: reqRow.id,
      },
      deps.jobQueue,
    );

    await recordAudit(tx, {
      actor: { id: actor.id, role: actor.role },
      action: "privacy.export_generated",
      entityType: "privacy_request",
      entityId: reqRow.id,
      payload: {
        requestId: reqRow.id,
        customerId: validatedPayload.account?.id ?? null,
        orderCount: validatedPayload.orders.length,
        consentCount: validatedPayload.consents.length,
      },
    });

    return ok({
      requestId: reqRow.id,
      filename: `exportacao-lgpd-${reqRow.id}.json`,
      payload: validatedPayload,
    });
  });
}

export interface AdminPrivacyErasureDeps {
  db?: AppDatabase;
  clock?: Clock;
  pseudonymSecret: string;
  resolveSubject: (
    tx: DbExecutor,
    req: PrivacyRequestRow,
  ) => Promise<{ customerId: string | null; contactEmail: string }>;
  canEraseSubject: (
    db: DbExecutor,
    subject: { customerId: string | null; contactEmail: string },
  ) => Promise<{ allowed: boolean; reason?: string }>;
  runErasers: (
    tx: DbExecutor,
    subject: { customerId: string | null; contactEmail: string },
    now: Date,
  ) => Promise<string[]>;
}

/**
 * Admin-only LGPD erasure/anonymization processing (F3a-07 AC-4, AC-5, AC-6, AC-7):
 * - Enforces shared open-order precondition (`canEraseSubject`).
 * - Executes domain erasers (identity + orders; privacy consents remain).
 * - Pseudonymizes `privacy_request.contact_email` with HMAC.
 * - Idempotent: re-executing an already `done` erasure request returns `ok({ alreadyDone: true })` without altering anything.
 */
export async function executeAdminPrivacyErasure(
  actor: StaffActor,
  rawInput: unknown,
  deps: AdminPrivacyErasureDeps,
): Promise<Result<{ requestId: string; alreadyDone: boolean }, PrivacyError>> {
  const authz = authorize(actor, "privacy.request_process");
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const parsed = adminPrivacyProcessSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message:
        parsed.error.issues[0]?.message ?? "Dados da solicitação inválidos.",
    });
  }

  const db = deps.db ?? getDb();
  const clock = deps.clock ?? systemClock;
  const now = clock.now();

  return db.transaction(async (tx) => {
    const [reqRow] = await tx
      .select()
      .from(privacyRequest)
      .where(eq(privacyRequest.id, parsed.data.requestId))
      .limit(1);

    if (!reqRow) {
      return err({ code: "NOT_FOUND", message: "Solicitação não encontrada." });
    }
    if (reqRow.type !== "erasure") {
      return err({
        code: "INVALID_STATE",
        message: "Esta solicitação não é de exclusão.",
      });
    }
    if (reqRow.status === "done") {
      return ok({ requestId: reqRow.id, alreadyDone: true });
    }
    if (reqRow.status !== "open") {
      return err({
        code: "INVALID_STATE",
        message: "Esta solicitação não está aberta para processamento.",
      });
    }

    const subject = await deps.resolveSubject(tx, reqRow);
    const eligibility = await deps.canEraseSubject(tx, subject);
    if (!eligibility.allowed) {
      return err({
        code: "ERASURE_BLOCKED",
        message:
          eligibility.reason ??
          "Não é possível excluir os dados enquanto houver pedidos em aberto.",
      });
    }

    const executedDomains = await deps.runErasers(tx, subject, now);
    const emailPseudonym = subject.contactEmail.startsWith("hmac:")
      ? subject.contactEmail
      : `hmac:${pseudonymize(subject.contactEmail, deps.pseudonymSecret, "privacy-erasure")}`;
    const verificationNote = `verificado por ${actor.id} via ${parsed.data.verificationMethod}`;

    await tx
      .update(privacyRequest)
      .set({
        customerId: subject.customerId,
        contactEmail: emailPseudonym,
        status: "done",
        processedBy: actor.id,
        processedAt: now,
        notes: verificationNote,
      })
      .where(eq(privacyRequest.id, reqRow.id));

    await recordAudit(tx, {
      actor: { id: actor.id, role: actor.role },
      action: "privacy.erasure_completed",
      entityType: "privacy_request",
      entityId: reqRow.id,
      payload: {
        requestId: reqRow.id,
        customerId: subject.customerId,
        domains: executedDomains,
      },
    });

    return ok({ requestId: reqRow.id, alreadyDone: false });
  });
}

/**
 * Admin-only LGPD request rejection with mandatory reason (F3a-07 AC-6, AC-7).
 */
export async function rejectAdminPrivacyRequest(
  actor: StaffActor,
  rawInput: unknown,
  deps?: { db?: AppDatabase; clock?: Clock },
): Promise<Result<{ requestId: string }, PrivacyError>> {
  const authz = authorize(actor, "privacy.request_process");
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const parsed = adminPrivacyRejectSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message:
        parsed.error.issues[0]?.message ?? "Informe o motivo da recusa.",
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  return db.transaction(async (tx) => {
    const [reqRow] = await tx
      .select({
        id: privacyRequest.id,
        status: privacyRequest.status,
      })
      .from(privacyRequest)
      .where(eq(privacyRequest.id, parsed.data.requestId))
      .limit(1);

    if (!reqRow) {
      return err({ code: "NOT_FOUND", message: "Solicitação não encontrada." });
    }
    if (reqRow.status !== "open") {
      return err({
        code: "INVALID_STATE",
        message: "Apenas solicitações abertas podem ser rejeitadas.",
      });
    }

    await tx
      .update(privacyRequest)
      .set({
        status: "rejected",
        processedBy: actor.id,
        processedAt: now,
        notes: `rejeitado por ${actor.id}: ${parsed.data.reason}`,
      })
      .where(eq(privacyRequest.id, reqRow.id));

    await recordAudit(tx, {
      actor: { id: actor.id, role: actor.role },
      action: "privacy.request_rejected",
      entityType: "privacy_request",
      entityId: reqRow.id,
      payload: { requestId: reqRow.id },
    });

    return ok({ requestId: reqRow.id });
  });
}
