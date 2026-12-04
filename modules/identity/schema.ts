import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { unit } from "@/lib/db/schema";

export const staffRoleEnum = pgEnum("staff_role", [
  "attendant",
  "pharmacist",
  "manager",
  "admin",
]);

export type StaffRole = (typeof staffRoleEnum.enumValues)[number];

// ---------------------------------------------------------------------------
// Customer Realm (ADR-009)
// ---------------------------------------------------------------------------

export const customerUser = pgTable("customer_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  phone: text("phone"),
  termsVersion: text("terms_version"),
  privacyVersion: text("privacy_version"),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  anonymizedAt: timestamp("anonymized_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const customerAddress = pgTable(
  "customer_address",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customerUser.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    cep: text("cep").notNull(),
    street: text("street").notNull(),
    number: text("number").notNull(),
    complement: text("complement"),
    neighborhood: text("neighborhood").notNull(),
    city: text("city").notNull(),
    ibgeCode: text("ibge_code"),
    reference: text("reference"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("customer_address_customer_id_idx").on(table.customerId),
    uniqueIndex("customer_address_one_default_per_customer_idx")
      .on(table.customerId)
      .where(sql`${table.isDefault} = true`),
  ],
);

export const customerSession = pgTable(
  "customer_session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => customerUser.id, { onDelete: "cascade" }),
  },
  (table) => [index("customer_session_user_id_idx").on(table.userId)],
);

export const customerAccount = pgTable(
  "customer_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => customerUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("customer_account_user_id_idx").on(table.userId)],
);

export const customerVerification = pgTable(
  "customer_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("customer_verification_identifier_idx").on(table.identifier)],
);

// ---------------------------------------------------------------------------
// Staff Realm (ADR-009 / F1-04)
// ---------------------------------------------------------------------------

export const staffUser = pgTable("staff_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  role: staffRoleEnum("role").notNull().default("attendant"),
  active: boolean("active").notNull().default(true),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  invitedBy: text("invited_by"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const staffSession = pgTable(
  "staff_session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => staffUser.id, { onDelete: "cascade" }),
  },
  (table) => [index("staff_session_user_id_idx").on(table.userId)],
);

export const staffAccount = pgTable(
  "staff_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => staffUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("staff_account_user_id_idx").on(table.userId)],
);

export const staffVerification = pgTable(
  "staff_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("staff_verification_identifier_idx").on(table.identifier)],
);

export const staffTwoFactor = pgTable(
  "staff_two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => staffUser.id, { onDelete: "cascade" }),
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count")
      .notNull()
      .default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [
    index("staff_two_factor_secret_idx").on(table.secret),
    index("staff_two_factor_user_id_idx").on(table.userId),
  ],
);

export const staffUnit = pgTable(
  "staff_unit",
  {
    staffId: text("staff_id")
      .notNull()
      .references(() => staffUser.id, { onDelete: "cascade" }),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => unit.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.staffId, table.unitId] })],
);

export const staffInvitation = pgTable(
  "staff_invitation",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    role: staffRoleEnum("role").notNull(),
    unitIds: uuid("unit_ids").array().notNull().default([]),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    invitedBy: text("invited_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("staff_invitation_email_idx").on(table.email)],
);

export type CustomerUserRow = typeof customerUser.$inferSelect;
export type CustomerAddressRow = typeof customerAddress.$inferSelect;
export type CustomerSessionRow = typeof customerSession.$inferSelect;
export type CustomerAccountRow = typeof customerAccount.$inferSelect;
export type CustomerVerificationRow = typeof customerVerification.$inferSelect;

export type StaffUserRow = typeof staffUser.$inferSelect;
export type StaffSessionRow = typeof staffSession.$inferSelect;
export type StaffAccountRow = typeof staffAccount.$inferSelect;
export type StaffVerificationRow = typeof staffVerification.$inferSelect;
export type StaffTwoFactorRow = typeof staffTwoFactor.$inferSelect;
export type StaffUnitRow = typeof staffUnit.$inferSelect;
export type StaffInvitationRow = typeof staffInvitation.$inferSelect;
