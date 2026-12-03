import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const unit = pgTable("unit", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  shortName: text("short_name").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const rateLimit = pgTable(
  "rate_limit",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(1),
  },
  (table) => [
    primaryKey({ columns: [table.key, table.windowStart] }),
    index("rate_limit_window_start_idx").on(table.windowStart),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorId: text("actor_id"),
    actorRole: text("actor_role"),
    unitId: uuid("unit_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_log_unit_id_created_at_idx").on(table.unitId, table.createdAt),
    index("audit_log_created_at_id_idx").on(table.createdAt, table.id),
    index("audit_log_action_created_at_idx").on(table.action, table.createdAt),
    index("audit_log_actor_id_created_at_idx").on(
      table.actorId,
      table.createdAt,
    ),
    index("audit_log_entity_type_created_at_idx").on(
      table.entityType,
      table.createdAt,
    ),
  ],
);

export const domainEvent = pgTable("domain_event", {
  id: uuid("id").defaultRandom().primaryKey(),
  eventType: text("event_type").notNull(),
  aggregateType: text("aggregate_type").notNull(),
  aggregateId: text("aggregate_id").notNull(),
  payload: jsonb("payload")
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type UnitInsert = typeof unit.$inferInsert;
export type UnitRow = typeof unit.$inferSelect;
export type RateLimitRow = typeof rateLimit.$inferSelect;
export type AuditLogInsert = typeof auditLog.$inferInsert;
export type AuditLogRow = typeof auditLog.$inferSelect;
export type DomainEventInsert = typeof domainEvent.$inferInsert;
export type DomainEventRow = typeof domainEvent.$inferSelect;
