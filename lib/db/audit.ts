import "server-only";
import {
  auditLog,
  domainEvent,
  type AuditLogRow,
  type DomainEventRow,
} from "./schema";
import type { DbExecutor } from "./types";

const MAX_PAYLOAD_DEPTH = 10;

const SENSITIVE_KEY_TOKENS = new Set([
  "email",
  "mail",
  "phone",
  "fone",
  "telefone",
  "celular",
  "cpf",
  "password",
  "senha",
  "authorization",
  "cookie",
  "token",
  "secret",
  "address",
  "endereco",
  "cep",
  "birth",
  "nascimento",
]);

const EMAIL_VALUE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const FORMATTED_CPF_VALUE = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/;

function keyTokens(key: string): string[] {
  return key
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase());
}

export class SensitivePayloadError extends Error {
  readonly key: string;

  constructor(key: string, reason: "key" | "value" | "depth" = "key") {
    super(
      reason === "key"
        ? `Payload contains disallowed sensitive key "${key}". Never store PII or secrets in audit_log or domain_event.`
        : reason === "value"
          ? `Payload value under "${key}" looks like personal data (e-mail or CPF).`
          : `Payload nested deeper than ${MAX_PAYLOAD_DEPTH} levels near "${key}".`,
    );
    this.name = "SensitivePayloadError";
    this.key = key;
  }
}

export function assertNoSensitiveKeys(
  value: unknown,
  currentKey = "payload",
  depth = 0,
): void {
  if (value === null || value === undefined) return;

  if (typeof value === "string") {
    if (EMAIL_VALUE.test(value) || FORMATTED_CPF_VALUE.test(value)) {
      throw new SensitivePayloadError(currentKey, "value");
    }
    return;
  }

  if (typeof value !== "object") return;

  if (depth > MAX_PAYLOAD_DEPTH) {
    throw new SensitivePayloadError(currentKey, "depth");
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoSensitiveKeys(item, currentKey, depth + 1);
    }
    return;
  }

  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (keyTokens(key).some((token) => SENSITIVE_KEY_TOKENS.has(token))) {
      throw new SensitivePayloadError(key, "key");
    }
    assertNoSensitiveKeys(val, key, depth + 1);
  }
}

export interface AuditActor {
  id?: string | null;
  role?: string | null;
}

export interface RecordAuditInput {
  actor: AuditActor;
  action: string;
  entityType: string;
  entityId?: string | null;
  unitId?: string | null;
  payload?: Record<string, unknown>;
}

export async function recordAudit(
  exec: DbExecutor,
  input: RecordAuditInput,
): Promise<AuditLogRow> {
  const payload = input.payload ?? {};
  assertNoSensitiveKeys(payload);

  const [row] = await exec
    .insert(auditLog)
    .values({
      actorId: input.actor.id ?? null,
      actorRole: input.actor.role ?? null,
      unitId: input.unitId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      payload,
    })
    .returning();

  if (!row) {
    throw new Error("Failed to insert audit_log record");
  }

  return row;
}

export interface EmitDomainEventInput {
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload?: Record<string, unknown>;
}

export async function emitDomainEvent(
  exec: DbExecutor,
  input: EmitDomainEventInput,
): Promise<DomainEventRow> {
  const payload = input.payload ?? {};
  assertNoSensitiveKeys(payload);

  const [row] = await exec
    .insert(domainEvent)
    .values({
      eventType: input.type,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      payload,
    })
    .returning();

  if (!row) {
    throw new Error("Failed to insert domain_event record");
  }

  return row;
}
