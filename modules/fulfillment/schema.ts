import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  time,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { unit } from "@/lib/db/schema";

export const deliveryFeeBand = pgTable(
  "delivery_fee_band",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "cascade" }),
    maxDistanceM: integer("max_distance_m").notNull(),
    feeCents: integer("fee_cents").notNull(),
    sort: integer("sort").notNull(),
  },
  (table) => [
    unique("delivery_fee_band_unit_sort_uniq").on(table.unitId, table.sort),
    unique("delivery_fee_band_unit_max_distance_uniq").on(
      table.unitId,
      table.maxDistanceM,
    ),
    index("delivery_fee_band_unit_sort_idx").on(table.unitId, table.sort),
    check(
      "delivery_fee_band_max_distance_positive_chk",
      sql`${table.maxDistanceM} > 0`,
    ),
    check(
      "delivery_fee_band_fee_non_negative_chk",
      sql`${table.feeCents} >= 0`,
    ),
    check("delivery_fee_band_sort_non_negative_chk", sql`${table.sort} >= 0`),
  ],
);

export const deliverySlotRule = pgTable(
  "delivery_slot_rule",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "cascade" }),
    weekday: integer("weekday").notNull(),
    starts: time("starts").notNull(),
    ends: time("ends").notNull(),
    slotMinutes: integer("slot_minutes").notNull(),
    capacity: integer("capacity").notNull(),
  },
  (table) => [
    index("delivery_slot_rule_unit_weekday_starts_idx").on(
      table.unitId,
      table.weekday,
      table.starts,
    ),
    check(
      "delivery_slot_rule_weekday_range_chk",
      sql`${table.weekday} >= 0 AND ${table.weekday} <= 6`,
    ),
    check(
      "delivery_slot_rule_starts_before_ends_chk",
      sql`${table.starts} < ${table.ends}`,
    ),
    check(
      "delivery_slot_rule_slot_minutes_positive_chk",
      sql`${table.slotMinutes} > 0`,
    ),
    check(
      "delivery_slot_rule_capacity_min_one_chk",
      sql`${table.capacity} >= 1`,
    ),
  ],
);

export type DeliveryFeeBandRow = typeof deliveryFeeBand.$inferSelect;
export type DeliverySlotRuleRow = typeof deliverySlotRule.$inferSelect;
