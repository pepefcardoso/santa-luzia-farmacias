import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { order } from "@/modules/orders/schema";

export const paymentProviderEnum = pgEnum("payment_provider", [
  "pagbank",
  "cielo",
  "fake",
]);

export type PaymentProviderName = (typeof paymentProviderEnum.enumValues)[number];

export const paymentMethodEnum = pgEnum("payment_method", [
  "pix",
  "credit_card",
]);

export type PaymentMethod = (typeof paymentMethodEnum.enumValues)[number];

export const paymentStatusEnum = pgEnum("payment_status", [
  "PENDING",
  "IN_REVIEW",
  "PAID",
  "FAILED",
  "EXPIRED",
  "CANCELLED",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
]);

export type PaymentStatus = (typeof paymentStatusEnum.enumValues)[number];

export const refundStatusEnum = pgEnum("refund_status", [
  "requested",
  "pending",
  "done",
  "failed",
]);

export type RefundStatus = (typeof refundStatusEnum.enumValues)[number];

export interface PaymentEventMinimalPayload {
  eventId: string;
  providerRef: string;
  status: PaymentStatus;
  amountCents: number;
  currency: string;
  occurredAt: string;
}

export const payment = pgTable(
  "payment",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "restrict" }),
    provider: paymentProviderEnum("provider").notNull(),
    method: paymentMethodEnum("method").notNull(),
    status: paymentStatusEnum("status").notNull().default("PENDING"),
    amountCents: integer("amount_cents").notNull(),
    installments: integer("installments").notNull().default(1),
    providerRef: text("provider_ref").notNull(),
    pixEmv: text("pix_emv"),
    pixExpiresAt: timestamp("pix_expires_at", { withTimezone: true }),
    failureCode: text("failure_code"),
    needsReview: boolean("needs_review").notNull().default(false),
    reviewReason: text("review_reason"),
    reconcileAttempts: integer("reconcile_attempts").notNull().default(0),
    reconcileNextAttemptAt: timestamp("reconcile_next_attempt_at", {
      withTimezone: true,
    }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    tokenHash: text("token_hash"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("payment_order_id_idx").on(table.orderId),
    index("payment_provider_ref_idx").on(table.provider, table.providerRef),
    index("payment_pix_expires_pending_idx")
      .on(table.pixExpiresAt)
      .where(sql`${table.method} = 'pix' AND ${table.status} = 'PENDING'`),
    uniqueIndex("payment_one_pending_pix_per_order_uidx")
      .on(table.orderId)
      .where(sql`${table.method} = 'pix' AND ${table.status} = 'PENDING'`),
    index("payment_needs_review_idx")
      .on(table.needsReview)
      .where(sql`${table.needsReview} = true`),
    index("payment_reconcile_due_idx")
      .on(table.updatedAt)
      .where(sql`${table.status} IN ('PENDING', 'IN_REVIEW')`),
    uniqueIndex("payment_token_hash_uidx")
      .on(table.tokenHash)
      .where(sql`${table.tokenHash} IS NOT NULL`),
    index("payment_card_failed_window_idx")
      .on(table.orderId, table.createdAt)
      .where(sql`${table.method} = 'credit_card' AND ${table.status} = 'FAILED'`),
    check("payment_amount_nonneg_chk", sql`${table.amountCents} >= 0`),
    check("payment_installments_pos_chk", sql`${table.installments} >= 1`),
    check(
      "payment_reconcile_attempts_nonneg_chk",
      sql`${table.reconcileAttempts} >= 0`,
    ),
  ],
);

export type PaymentRow = typeof payment.$inferSelect;
export type NewPaymentRow = typeof payment.$inferInsert;

export const paymentEvent = pgTable(
  "payment_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: paymentProviderEnum("provider").notNull(),
    eventId: text("event_id").notNull(),
    payload: jsonb("payload").$type<PaymentEventMinimalPayload>().notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("payment_event_provider_event_uidx").on(
      table.provider,
      table.eventId,
    ),
    index("payment_event_unprocessed_idx")
      .on(table.receivedAt)
      .where(sql`${table.processedAt} IS NULL`),
  ],
);

export type PaymentEventRow = typeof paymentEvent.$inferSelect;
export type NewPaymentEventRow = typeof paymentEvent.$inferInsert;

export const refund = pgTable(
  "refund",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payment.id, { onDelete: "restrict" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "restrict" }),
    amountCents: integer("amount_cents").notNull(),
    status: refundStatusEnum("status").notNull().default("requested"),
    providerRef: text("provider_ref"),
    idempotencyKey: text("idempotency_key"),
    failureCode: text("failure_code"),
    attempts: integer("attempts").notNull().default(0),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("refund_payment_id_idx").on(table.paymentId),
    index("refund_order_id_idx").on(table.orderId),
    uniqueIndex("refund_idempotency_key_uidx")
      .on(table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("refund_pending_review_idx")
      .on(table.status, table.createdAt)
      .where(sql`${table.status} IN ('requested', 'failed')`),
    check("refund_amount_pos_chk", sql`${table.amountCents} > 0`),
    check("refund_attempts_nonneg_chk", sql`${table.attempts} >= 0`),
  ],
);

export type RefundRow = typeof refund.$inferSelect;
export type NewRefundRow = typeof refund.$inferInsert;
