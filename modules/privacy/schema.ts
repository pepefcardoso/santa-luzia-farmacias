import {
  boolean,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { customerUser } from "@/modules/identity/schema";

export const consentSubjectTypeEnum = pgEnum("consent_subject_type", [
  "customer",
  "guest",
]);

export const consentPurposeEnum = pgEnum("consent_purpose", [
  "terms",
  "privacy",
  "marketing_email",
  "invoice_cpf",
]);

export const privacyRequestTypeEnum = pgEnum("privacy_request_type", [
  "export",
  "erasure",
]);

export const privacyRequestStatusEnum = pgEnum("privacy_request_status", [
  "pending_verification",
  "open",
  "in_progress",
  "done",
  "rejected",
]);

/**
 * Append-only consent ledger (F1-08).
 * Migration revokes UPDATE/DELETE/TRUNCATE from `app` and attaches `prevent_append_only_mutation()`.
 */
export const consent = pgTable(
  "consent",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subjectType: consentSubjectTypeEnum("subject_type").notNull(),
    subjectRef: text("subject_ref").notNull(),
    purpose: consentPurposeEnum("purpose").notNull(),
    granted: boolean("granted").notNull(),
    documentVersion: text("document_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("consent_subject_idx").on(
      table.subjectType,
      table.subjectRef,
      table.createdAt,
    ),
  ],
);

export const privacyRequest = pgTable(
  "privacy_request",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    customerId: text("customer_id").references(() => customerUser.id, {
      onDelete: "set null",
    }),
    contactEmail: text("contact_email").notNull(),
    type: privacyRequestTypeEnum("type").notNull(),
    status: privacyRequestStatusEnum("status").notNull().default("open"),
    verifyTokenHash: text("verify_token_hash"),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    processedBy: text("processed_by"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    notes: text("notes"),
  },
  (table) => [
    index("privacy_request_customer_id_idx").on(table.customerId),
    index("privacy_request_status_idx").on(table.status, table.requestedAt),
  ],
);

export type ConsentRow = typeof consent.$inferSelect;
export type PrivacyRequestRow = typeof privacyRequest.$inferSelect;
