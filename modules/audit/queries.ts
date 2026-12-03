import "server-only";
import { and, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import {
  listAuditLogsFilterSchema,
  type AuditLogEntryDto,
  type AuditLogPageDto,
} from "./dto";

const cursorPayloadSchema = z.object({
  createdAt: z.string().datetime({ offset: true }),
  id: z.uuid(),
});

export function encodeAuditCursor(createdAt: Date, id: string): string {
  return Buffer.from(
    JSON.stringify({ createdAt: createdAt.toISOString(), id }),
    "utf8",
  ).toString("base64url");
}

export function decodeAuditCursor(
  cursor: string,
): { createdAt: Date; id: string } | null {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = cursorPayloadSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    return {
      createdAt: new Date(parsed.data.createdAt),
      id: parsed.data.id,
    };
  } catch {
    return null;
  }
}

export interface ListAuditLogsError {
  code: "FORBIDDEN" | "INVALID_INPUT";
  message: string;
}

/**
 * Queries `audit_log` with cursor pagination `(created_at DESC, id DESC)` (F1-07 AC-4).
 * - Admin can view all units (including null-unit global events) or filter by `unitId`.
 * - Non-admin with `audit.view` (`manager`) sees ONLY rows matching their authorized `unitIds`
 *   (never another unit and never null-unit global events).
 */
export async function listAuditLogs(
  actor: Actor,
  rawFilter: unknown = {},
  deps?: { db?: DbExecutor },
): Promise<Result<AuditLogPageDto, ListAuditLogsError>> {
  const parsed = listAuditLogsFilterSchema.safeParse(rawFilter);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Filtros de auditoria inválidos.",
    });
  }

  const filter = parsed.data;
  const isAdmin = actor.realm === "staff" && actor.isAdmin;

  // Authorize requested unit or at least one authorized unit for non-admin
  const unitToCheck =
    filter.unitId ??
    (actor.realm === "staff" && !isAdmin ? actor.unitIds[0] : undefined);

  const authz = authorize(actor, "audit.view", { unitId: unitToCheck });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const conditions: SQL[] = [];

  if (isAdmin) {
    if (filter.unitId) {
      conditions.push(eq(auditLog.unitId, filter.unitId));
    }
  } else if (actor.realm === "staff") {
    if (filter.unitId) {
      conditions.push(eq(auditLog.unitId, filter.unitId));
    } else {
      if (actor.unitIds.length === 0) {
        return ok({ items: [], nextCursor: null });
      }
      conditions.push(inArray(auditLog.unitId, [...actor.unitIds]));
    }
  }

  if (filter.from) {
    conditions.push(gte(auditLog.createdAt, new Date(filter.from)));
  }
  if (filter.to) {
    conditions.push(lte(auditLog.createdAt, new Date(filter.to)));
  }
  if (filter.action) {
    conditions.push(eq(auditLog.action, filter.action));
  }
  if (filter.entityType) {
    conditions.push(eq(auditLog.entityType, filter.entityType));
  }
  if (filter.actorId) {
    conditions.push(eq(auditLog.actorId, filter.actorId));
  }

  if (filter.cursor) {
    const decoded = decodeAuditCursor(filter.cursor);
    if (!decoded) {
      return err({ code: "INVALID_INPUT", message: "Cursor inválido." });
    }
    conditions.push(
      sql`(${auditLog.createdAt}, ${auditLog.id}) < (${decoded.createdAt.toISOString()}::timestamptz, ${decoded.id}::uuid)`,
    );
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(auditLog)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(filter.limit + 1);

  const hasMore = rows.length > filter.limit;
  const pageRows = hasMore ? rows.slice(0, filter.limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  const items: AuditLogEntryDto[] = pageRows.map((r) => ({
    id: r.id,
    actorId: r.actorId,
    actorRole: r.actorRole,
    unitId: r.unitId,
    action: r.action,
    entityType: r.entityType,
    entityId: r.entityId,
    payload: r.payload,
    createdAt: r.createdAt.toISOString(),
  }));

  return ok({
    items,
    nextCursor:
      hasMore && lastRow
        ? encodeAuditCursor(lastRow.createdAt, lastRow.id)
        : null,
  });
}
