import { desc, sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});
import { unit } from "@/lib/db/schema";
import { product } from "@/modules/catalog/schema";
import { customerUser } from "@/modules/identity/schema";

export const orderNumberSeq = pgSequence("order_number_seq", {
  startWith: 1,
  increment: 1,
});

export const orderStatusEnum = pgEnum("order_status", [
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "CONFIRMED_PAY_AT_STORE",
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
  "COMPLETED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
  "REFUNDED",
]);

export type OrderStatus = (typeof orderStatusEnum.enumValues)[number];

export const fulfillmentTypeEnum = pgEnum("fulfillment_type", [
  "pickup",
  "delivery",
]);

export type FulfillmentType = (typeof fulfillmentTypeEnum.enumValues)[number];

export const paymentModeEnum = pgEnum("payment_mode", [
  "online",
  "pay_at_store",
]);

export type PaymentMode = (typeof paymentModeEnum.enumValues)[number];

export const fiscalStatusEnum = pgEnum("fiscal_status", [
  "not_entered",
  "entered",
  "invoiced",
]);

export type FiscalStatus = (typeof fiscalStatusEnum.enumValues)[number];

export const orderActorTypeEnum = pgEnum("order_actor_type", [
  "staff",
  "customer",
  "system",
]);

export type OrderActorType = (typeof orderActorTypeEnum.enumValues)[number];

export const order = pgTable(
  "order",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    number: text("number").notNull().unique(),
    publicId: text("public_id").notNull().unique(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "restrict" }),
    customerId: text("customer_id").references(() => customerUser.id, {
      onDelete: "set null",
    }),
    contactName: text("contact_name").notNull(),
    contactEmail: text("contact_email").notNull(),
    contactPhone: text("contact_phone").notNull(),
    fulfillmentType: fulfillmentTypeEnum("fulfillment_type").notNull(),
    paymentMode: paymentModeEnum("payment_mode").notNull(),
    status: orderStatusEnum("status").notNull().default("PENDING_CONFIRMATION"),
    fiscalStatus: fiscalStatusEnum("fiscal_status")
      .notNull()
      .default("not_entered"),
    subtotalCents: integer("subtotal_cents").notNull(),
    discountCents: integer("discount_cents").notNull().default(0),
    shippingCents: integer("shipping_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull(),
    refundedCents: integer("refunded_cents").notNull().default(0),
    storePaymentMethod: text("store_payment_method"),
    storePaymentAmountCents: integer("store_payment_amount_cents"),
    storePaymentRecordedAt: timestamp("store_payment_recorded_at", {
      withTimezone: true,
    }),
    customerNote: text("customer_note"),
    deliveryAddress: jsonb("delivery_address").$type<Record<
      string,
      unknown
    > | null>(),
    deliveryDistanceM: integer("delivery_distance_m"),
    deliverySlotStart: timestamp("delivery_slot_start", { withTimezone: true }),
    deliverySlotEnd: timestamp("delivery_slot_end", { withTimezone: true }),
    deliveryApprox: boolean("delivery_approx").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    revision: integer("revision").notNull().default(0),
    trierSaleNumber: text("trier_sale_number"),
    trierInvoiceNumber: text("trier_invoice_number"),
    trierInvoiceKey: text("trier_invoice_key"),
    invoiceCpfEnc: text("invoice_cpf_enc"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    requestHash: text("request_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("order_unit_status_created_idx").on(
      table.unitId,
      table.status,
      desc(table.createdAt),
    ),
    index("order_customer_id_idx").on(table.customerId),
    index("order_contact_email_idx").on(table.contactEmail),
    check("order_subtotal_nonneg_chk", sql`${table.subtotalCents} >= 0`),
    check("order_discount_nonneg_chk", sql`${table.discountCents} >= 0`),
    check("order_shipping_nonneg_chk", sql`${table.shippingCents} >= 0`),
    check("order_total_nonneg_chk", sql`${table.totalCents} >= 0`),
    check("order_refunded_nonneg_chk", sql`${table.refundedCents} >= 0`),
    check(
      "order_refunded_le_total_chk",
      sql`${table.refundedCents} <= ${table.totalCents}`,
    ),
    check(
      "order_total_formula_chk",
      sql`${table.totalCents} = ${table.subtotalCents} + ${table.shippingCents} - ${table.discountCents}`,
    ),
  ],
);

export const orderItem = pgTable(
  "order_item",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "restrict" }),
    nameSnapshot: text("name_snapshot").notNull(),
    eanSnapshot: text("ean_snapshot"),
    trierCodeSnapshot: text("trier_code_snapshot"),
    unitPriceCents: integer("unit_price_cents").notNull(),
    originalQuantity: integer("original_quantity").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
    unavailableReason: text("unavailable_reason"),
  },
  (table) => [
    index("order_item_order_id_idx").on(table.orderId),
    check("order_item_price_nonneg_chk", sql`${table.unitPriceCents} >= 0`),
    check(
      "order_item_orig_qty_pos_chk",
      sql`${table.originalQuantity} > 0`,
    ),
    check(
      "order_item_qty_bounds_chk",
      sql`${table.quantity} >= 0 AND ${table.quantity} <= ${table.originalQuantity}`,
    ),
    check(
      "order_item_line_total_chk",
      sql`${table.lineTotalCents} = ${table.unitPriceCents} * ${table.quantity}`,
    ),
  ],
);

export const orderRevision = pgTable(
  "order_revision",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "restrict" }),
    revisionNo: integer("revision_no").notNull(),
    actorId: text("actor_id"),
    reason: text("reason").notNull(),
    before: jsonb("before").$type<Record<string, unknown>>().notNull(),
    after: jsonb("after").$type<Record<string, unknown>>().notNull(),
    totalBeforeCents: integer("total_before_cents").notNull(),
    totalAfterCents: integer("total_after_cents").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("order_revision_order_id_idx").on(table.orderId)],
);

export const orderStatusHistory = pgTable(
  "order_status_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "restrict" }),
    fromStatus: orderStatusEnum("from_status"),
    toStatus: orderStatusEnum("to_status").notNull(),
    actorType: orderActorTypeEnum("actor_type").notNull(),
    actorId: text("actor_id"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("order_status_history_order_id_created_idx").on(
      table.orderId,
      table.createdAt,
    ),
  ],
);

export const orderAccessToken = pgTable(
  "order_access_token",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "restrict" }),
    tokenHash: bytea("token_hash").notNull().unique(),
    scopes: text("scopes").array().notNull(),
    label: text("label").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("order_access_token_order_id_idx").on(table.orderId),
    index("order_access_token_active_order_idx")
      .on(table.orderId, table.expiresAt)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

export type OrderRow = typeof order.$inferSelect;
export type OrderItemRow = typeof orderItem.$inferSelect;
export type OrderRevisionRow = typeof orderRevision.$inferSelect;
export type OrderStatusHistoryRow = typeof orderStatusHistory.$inferSelect;
export type OrderAccessTokenRow = typeof orderAccessToken.$inferSelect;
