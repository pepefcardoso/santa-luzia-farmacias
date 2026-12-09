import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { unit } from "@/lib/db/schema";
import { order } from "@/modules/orders/schema";

export const deliverySlotBookingStatusEnum = pgEnum(
  "delivery_slot_booking_status",
  ["tentative", "confirmed", "released"],
);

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

export const geocodeCache = pgTable(
  "geocode_cache",
  {
    keyHash: text("key_hash").primaryKey(),
    lat: numeric("lat", { precision: 9, scale: 6 }).notNull(),
    lng: numeric("lng", { precision: 9, scale: 6 }).notNull(),
    provider: text("provider").notNull(),
    precision: text("precision").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("geocode_cache_expires_at_idx").on(table.expiresAt),
    check(
      "geocode_cache_key_hash_len_chk",
      sql`length(${table.keyHash}) = 64`,
    ),
    check(
      "geocode_cache_lat_range_chk",
      sql`${table.lat} >= -90 AND ${table.lat} <= 90`,
    ),
    check(
      "geocode_cache_lng_range_chk",
      sql`${table.lng} >= -180 AND ${table.lng} <= 180`,
    ),
    check(
      "geocode_cache_precision_chk",
      sql`${table.precision} IN ('address', 'cep')`,
    ),
    check(
      "geocode_cache_provider_non_empty_chk",
      sql`length(${table.provider}) > 0`,
    ),
  ],
);

export const routeCache = pgTable(
  "route_cache",
  {
    keyHash: text("key_hash").primaryKey(),
    distanceM: integer("distance_m").notNull(),
    durationS: integer("duration_s").notNull(),
    provider: text("provider").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("route_cache_expires_at_idx").on(table.expiresAt),
    check(
      "route_cache_key_hash_len_chk",
      sql`length(${table.keyHash}) = 64`,
    ),
    check(
      "route_cache_distance_non_negative_chk",
      sql`${table.distanceM} >= 0`,
    ),
    check(
      "route_cache_duration_non_negative_chk",
      sql`${table.durationS} >= 0`,
    ),
    check(
      "route_cache_provider_non_empty_chk",
      sql`length(${table.provider}) > 0`,
    ),
  ],
);

export const deliverySlotBooking = pgTable(
  "delivery_slot_booking",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .unique()
      .references(() => order.id, { onDelete: "restrict" }),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "restrict" }),
    slotDate: date("slot_date", { mode: "string" }).notNull(),
    starts: time("starts").notNull(),
    ends: time("ends").notNull(),
    status: deliverySlotBookingStatusEnum("status")
      .notNull()
      .default("tentative"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("delivery_slot_booking_unit_date_slot_status_idx").on(
      table.unitId,
      table.slotDate,
      table.starts,
      table.ends,
      table.status,
    ),
    index("delivery_slot_booking_active_slot_idx")
      .on(table.unitId, table.slotDate, table.starts, table.ends)
      .where(sql`${table.status} IN ('tentative', 'confirmed')`),
    check(
      "delivery_slot_booking_starts_before_ends_chk",
      sql`${table.starts} < ${table.ends}`,
    ),
  ],
);

export type DeliveryFeeBandRow = typeof deliveryFeeBand.$inferSelect;
export type DeliverySlotRuleRow = typeof deliverySlotRule.$inferSelect;
export type DeliverySlotBookingRow = typeof deliverySlotBooking.$inferSelect;
export type GeocodeCacheRow = typeof geocodeCache.$inferSelect;
export type RouteCacheRow = typeof routeCache.$inferSelect;
