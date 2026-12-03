import { desc, sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { unit } from "@/lib/db/schema";
import { product } from "@/modules/catalog/schema";

export const stockMovementReasonEnum = pgEnum("stock_movement_reason", [
  "MANUAL_EDIT",
  "REVIEW_PAGE",
  "IMPORT",
  "ORDER_PICKED",
  "ORDER_RETURNED",
]);

export type StockMovementReason =
  (typeof stockMovementReasonEnum.enumValues)[number];

export const stockReservationStatusEnum = pgEnum("stock_reservation_status", [
  "active",
  "committed",
  "released",
]);

export type StockReservationStatus =
  (typeof stockReservationStatusEnum.enumValues)[number];

export const stockLevel = pgTable(
  "stock_level",
  {
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "restrict" }),
    onHand: integer("on_hand").notNull().default(0),
    version: integer("version").notNull().default(0),
    countedAt: timestamp("counted_at", { withTimezone: true }),
    countedBy: text("counted_by"),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.unitId, table.productId] }),
    index("stock_level_product_id_idx").on(table.productId),
    check("stock_level_on_hand_non_negative_chk", sql`${table.onHand} >= 0`),
    check("stock_level_version_non_negative_chk", sql`${table.version} >= 0`),
  ],
);

export const stockMovement = pgTable(
  "stock_movement",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "restrict" }),
    delta: integer("delta").notNull(),
    before: integer("before").notNull(),
    after: integer("after").notNull(),
    reason: stockMovementReasonEnum("reason").notNull(),
    referenceType: text("reference_type"),
    referenceId: text("reference_id"),
    actorId: text("actor_id"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("stock_movement_product_unit_created_at_idx").on(
      table.productId,
      table.unitId,
      desc(table.createdAt),
    ),
    check(
      "stock_movement_after_equals_before_plus_delta_chk",
      sql`${table.after} = ${table.before} + ${table.delta}`,
    ),
    check(
      "stock_movement_non_negative_chk",
      sql`${table.before} >= 0 AND ${table.after} >= 0`,
    ),
  ],
);

export const stockReservation = pgTable(
  "stock_reservation",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "restrict" }),
    qty: integer("qty").notNull(),
    referenceType: text("reference_type").notNull(),
    referenceId: uuid("reference_id").notNull(),
    status: stockReservationStatusEnum("status").notNull().default("active"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (table) => [
    index("stock_reservation_active_unit_product_idx")
      .on(table.unitId, table.productId)
      .where(sql`${table.status} = 'active'`),
    index("stock_reservation_reference_idx").on(
      table.referenceType,
      table.referenceId,
    ),
    index("stock_reservation_expires_at_idx")
      .on(table.expiresAt)
      .where(sql`${table.status} = 'active'`),
    check("stock_reservation_qty_positive_chk", sql`${table.qty} > 0`),
  ],
);

export type StockLevelRow = typeof stockLevel.$inferSelect;
export type StockMovementRow = typeof stockMovement.$inferSelect;
export type StockReservationRow = typeof stockReservation.$inferSelect;
