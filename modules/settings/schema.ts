import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { unit } from "@/lib/db/schema";

export const GLOBAL_SCOPE_ID = "00000000-0000-0000-0000-000000000000";

export const settingScopeEnum = pgEnum("setting_scope", ["global", "unit"]);

export const appSetting = pgTable(
  "app_setting",
  {
    key: text("key").notNull(),
    scope: settingScopeEnum("scope").notNull(),
    scopeId: uuid("scope_id").notNull().default(GLOBAL_SCOPE_ID),
    value: jsonb("value").$type<unknown>().notNull(),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.key, table.scope, table.scopeId] }),
    index("app_setting_scope_scope_id_idx").on(table.scope, table.scopeId),
  ],
);

export const unitProfile = pgTable("unit_profile", {
  unitId: uuid("unit_id")
    .primaryKey()
    .references(() => unit.id, { onDelete: "cascade" }),
  legalName: text("legal_name"),
  cnpj: text("cnpj"),
  addressLine: text("address_line").notNull(),
  neighborhood: text("neighborhood").notNull(),
  city: text("city").notNull(),
  state: text("state").notNull(),
  cep: text("cep").notNull(),
  lat: numeric("lat", { precision: 9, scale: 6 }),
  lng: numeric("lng", { precision: 9, scale: 6 }),
  phone: text("phone").notNull(),
  whatsapp: text("whatsapp").notNull(),
  email: text("email"),
  pickupEnabled: boolean("pickup_enabled").notNull().default(true),
  deliveryEnabled: boolean("delivery_enabled").notNull().default(false),
  temporarilyClosed: boolean("temporarily_closed").notNull().default(false),
  notes: text("notes"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const unitHours = pgTable(
  "unit_hours",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "cascade" }),
    weekday: integer("weekday").notNull(),
    opens: time("opens").notNull(),
    closes: time("closes").notNull(),
  },
  (table) => [
    index("unit_hours_unit_weekday_opens_idx").on(
      table.unitId,
      table.weekday,
      table.opens,
    ),
    check(
      "unit_hours_weekday_range_chk",
      sql`${table.weekday} >= 0 AND ${table.weekday} <= 6`,
    ),
    check("unit_hours_opens_before_closes_chk", sql`${table.opens} < ${table.closes}`),
  ],
);

export const unitClosure = pgTable(
  "unit_closure",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    unitId: uuid("unit_id").references(() => unit.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    opens: time("opens"),
    closes: time("closes"),
    reason: text("reason").notNull(),
  },
  (table) => [
    index("unit_closure_date_unit_idx").on(table.date, table.unitId),
    check(
      "unit_closure_times_consistent_chk",
      sql`(${table.opens} IS NULL AND ${table.closes} IS NULL) OR (${table.opens} IS NOT NULL AND ${table.closes} IS NOT NULL AND ${table.opens} < ${table.closes})`,
    ),
  ],
);

export type AppSettingRow = typeof appSetting.$inferSelect;
export type UnitProfileRow = typeof unitProfile.$inferSelect;
export type UnitHoursRow = typeof unitHours.$inferSelect;
export type UnitClosureRow = typeof unitClosure.$inferSelect;
