import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const jobStatusEnum = pgEnum("job_status", [
  "pending",
  "running",
  "done",
  "failed",
]);

export type JobStatus = (typeof jobStatusEnum.enumValues)[number];

export const job = pgTable(
  "job",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    data: jsonb("data")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: jobStatusEnum("status").notNull().default("pending"),
    priority: integer("priority").notNull().default(0),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    lastErrorCode: text("last_error_code"),
    dedupeKey: text("dedupe_key").unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("job_pending_run_at_idx")
      .on(table.runAt)
      .where(sql`${table.status} = 'pending'`),
    index("job_running_locked_at_idx")
      .on(table.lockedAt)
      .where(sql`${table.status} = 'running'`),
    index("job_name_finished_at_idx").on(table.name, table.finishedAt),
  ],
);

export type JobRow = typeof job.$inferSelect;
export type JobInsert = typeof job.$inferInsert;
