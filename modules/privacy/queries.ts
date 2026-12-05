import "server-only";
import { and, asc, desc, eq, inArray, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import {
  adminPrivacyListFilterSchema,
  type AdminPrivacyRequestDto,
  type ConsentDto,
  type ConsentPurpose,
  type PrivacyError,
  type PrivacyExportPayloadDto,
  type PrivacyRequestDto,
} from "./dto";
import { consent, privacyRequest, type PrivacyRequestRow } from "./schema";

export async function listCustomerConsents(
  actor: Actor,
  ownerId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<ConsentDto[], PrivacyError>> {
  const authz = authorize(actor, "privacy.request_submit", { ownerId });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(consent)
    .where(
      and(eq(consent.subjectType, "customer"), eq(consent.subjectRef, ownerId)),
    )
    .orderBy(desc(consent.createdAt));

  return ok(
    rows.map((r) => ({
      id: r.id,
      purpose: r.purpose as ConsentPurpose,
      granted: r.granted,
      documentVersion: r.documentVersion,
      createdAt: r.createdAt.toISOString(),
    })),
  );
}

export async function listCustomerPrivacyRequests(
  actor: Actor,
  ownerId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<PrivacyRequestDto[], PrivacyError>> {
  const authz = authorize(actor, "privacy.request_submit", { ownerId });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(privacyRequest)
    .where(eq(privacyRequest.customerId, ownerId))
    .orderBy(desc(privacyRequest.requestedAt));

  return ok(
    rows.map((r) => ({
      id: r.id,
      type: r.type,
      status: r.status,
      requestedAt: r.requestedAt.toISOString(),
      processedAt: r.processedAt ? r.processedAt.toISOString() : null,
    })),
  );
}

function toAdminPrivacyRequestDto(row: PrivacyRequestRow): AdminPrivacyRequestDto {
  return {
    id: row.id,
    customerId: row.customerId,
    contactEmail: row.contactEmail,
    type: row.type,
    status: row.status,
    requestedAt: row.requestedAt.toISOString(),
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    processedBy: row.processedBy,
    processedAt: row.processedAt ? row.processedAt.toISOString() : null,
    notes: row.notes,
  };
}

/**
 * Lists LGPD privacy requests for admin processing (F3a-07 AC-7).
 * Strictly requires `privacy.request_process` (admin only).
 */
export async function listAdminPrivacyRequests(
  actor: Actor,
  rawFilter: unknown = {},
  deps?: { db?: DbExecutor },
): Promise<Result<AdminPrivacyRequestDto[], PrivacyError>> {
  const authz = authorize(actor, "privacy.request_process");
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const parsed = adminPrivacyListFilterSchema.safeParse(rawFilter ?? {});
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Filtro inválido." });
  }

  const db = deps?.db ?? getDb();
  const whereClause =
    parsed.data.status === "all"
      ? undefined
      : eq(privacyRequest.status, parsed.data.status);

  const orderByClause =
    parsed.data.status === "open"
      ? asc(privacyRequest.requestedAt)
      : desc(privacyRequest.requestedAt);

  const rows = await db
    .select()
    .from(privacyRequest)
    .where(whereClause)
    .orderBy(orderByClause)
    .limit(100);

  return ok(rows.map(toAdminPrivacyRequestDto));
}

const uuidSchema = z.uuid();

export async function getAdminPrivacyRequestById(
  actor: Actor,
  requestId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<AdminPrivacyRequestDto, PrivacyError>> {
  const authz = authorize(actor, "privacy.request_process");
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  if (!uuidSchema.safeParse(requestId).success) {
    return err({ code: "NOT_FOUND", message: "Solicitação não encontrada." });
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select()
    .from(privacyRequest)
    .where(eq(privacyRequest.id, requestId))
    .limit(1);

  if (!row) {
    return err({ code: "NOT_FOUND", message: "Solicitação não encontrada." });
  }

  return ok(toAdminPrivacyRequestDto(row));
}

/**
 * Loads minimal data needed by the `notifications.send_email` worker at send time (ADR-010, ADR-012).
 */
export async function loadPrivacyEmailContext(
  privacyRequestId: string,
  deps?: { db?: DbExecutor },
): Promise<{
  privacyRequestId: string;
  contactEmail: string;
  type: "export" | "erasure";
  status: "pending_verification" | "open" | "in_progress" | "done" | "rejected";
} | null> {
  if (!uuidSchema.safeParse(privacyRequestId).success) {
    return null;
  }
  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      id: privacyRequest.id,
      contactEmail: privacyRequest.contactEmail,
      type: privacyRequest.type,
      status: privacyRequest.status,
    })
    .from(privacyRequest)
    .where(eq(privacyRequest.id, privacyRequestId))
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    privacyRequestId: row.id,
    contactEmail: row.contactEmail,
    type: row.type,
    status: row.status,
  };
}

/**
 * Exports append-only consent records belonging strictly to a data subject
 * (customer account consents and/or guest order consents, F3a-07 AC-3).
 */
export async function exportSubjectConsents(
  db: DbExecutor,
  subject: {
    customerId?: string | null;
    guestOrderIds?: readonly string[];
  },
): Promise<PrivacyExportPayloadDto["consents"]> {
  const conditions: SQL[] = [];
  if (subject.customerId) {
    conditions.push(
      and(
        eq(consent.subjectType, "customer"),
        eq(consent.subjectRef, subject.customerId),
      )!,
    );
  }
  if (subject.guestOrderIds && subject.guestOrderIds.length > 0) {
    conditions.push(
      and(
        eq(consent.subjectType, "guest"),
        inArray(consent.subjectRef, [...subject.guestOrderIds]),
      )!,
    );
  }
  if (conditions.length === 0) {
    return [];
  }

  const rows = await db
    .select()
    .from(consent)
    .where(conditions.length === 1 ? conditions[0] : or(...conditions))
    .orderBy(desc(consent.createdAt));

  return rows.map((r) => ({
    id: r.id,
    subjectType: r.subjectType,
    purpose: r.purpose as ConsentPurpose,
    granted: r.granted,
    documentVersion: r.documentVersion,
    createdAt: r.createdAt.toISOString(),
  }));
}
