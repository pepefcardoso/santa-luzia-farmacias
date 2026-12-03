import { z } from "zod";

export const listAuditLogsFilterSchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  action: z.string().trim().min(1).max(100).optional(),
  entityType: z.string().trim().min(1).max(100).optional(),
  actorId: z.string().trim().min(1).max(120).optional(),
  unitId: z.uuid().optional(),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type ListAuditLogsFilter = z.infer<typeof listAuditLogsFilterSchema>;

export interface AuditLogEntryDto {
  id: string;
  actorId: string | null;
  actorRole: string | null;
  unitId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface AuditLogPageDto {
  items: AuditLogEntryDto[];
  nextCursor: string | null;
}
