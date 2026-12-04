import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const productStatusEnum = pgEnum("product_status", [
  "draft",
  "published",
  "archived",
  "quarantined",
]);

export type ProductStatus = (typeof productStatusEnum.enumValues)[number];

export const category = pgTable(
  "category",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    parentId: uuid("parent_id").references((): AnyPgColumn => category.id, {
      onDelete: "restrict",
    }),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    sort: integer("sort").notNull().default(0),
    sellable: boolean("sellable").notNull().default(false),
    requiresReview: boolean("requires_review").notNull().default(false),
    published: boolean("published").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("category_parent_id_idx").on(table.parentId),
    index("category_sort_name_idx").on(table.sort, table.name),
  ],
);

export const brand = pgTable("brand", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const product = pgTable(
  "product",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => category.id, { onDelete: "restrict" }),
    brandId: uuid("brand_id").references(() => brand.id, {
      onDelete: "set null",
    }),
    ean: text("ean"),
    sku: text("sku"),
    trierCode: integer("trier_code"),
    priceCents: integer("price_cents").notNull().default(0),
    promoPriceCents: integer("promo_price_cents"),
    promoStartsAt: timestamp("promo_starts_at", { withTimezone: true }),
    promoEndsAt: timestamp("promo_ends_at", { withTimezone: true }),
    maxPerCart: integer("max_per_cart").notNull().default(10),
    status: productStatusEnum("status").notNull().default("draft"),
    quarantineReason: text("quarantine_reason"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    publishedOnce: boolean("published_once").notNull().default(false),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('portuguese', public.immutable_unaccent(coalesce(name, ''))), 'A') || setweight(to_tsvector('portuguese', public.immutable_unaccent(coalesce(description, ''))), 'B')`,
    ),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("product_ean_unique_idx")
      .on(table.ean)
      .where(sql`${table.ean} IS NOT NULL`),
    uniqueIndex("product_sku_unique_idx")
      .on(table.sku)
      .where(sql`${table.sku} IS NOT NULL`),
    uniqueIndex("product_trier_code_unique_idx")
      .on(table.trierCode)
      .where(sql`${table.trierCode} IS NOT NULL`),
    index("product_search_vector_gin_idx").using("gin", table.searchVector),
    index("product_name_trgm_idx").using("gin", sql`${table.name} gin_trgm_ops`),
    index("product_category_id_idx").on(table.categoryId),
    index("product_brand_id_idx").on(table.brandId),
    index("product_status_idx").on(table.status),
    check("product_price_cents_non_negative_chk", sql`${table.priceCents} >= 0`),
    check(
      "product_promo_price_valid_chk",
      sql`${table.promoPriceCents} IS NULL OR (${table.promoPriceCents} >= 0 AND ${table.promoPriceCents} < ${table.priceCents})`,
    ),
    check(
      "product_promo_window_valid_chk",
      sql`${table.promoStartsAt} IS NULL OR ${table.promoEndsAt} IS NULL OR ${table.promoStartsAt} < ${table.promoEndsAt}`,
    ),
    check("product_max_per_cart_positive_chk", sql`${table.maxPerCart} > 0`),
  ],
);

export const productImage = pgTable(
  "product_image",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    productId: uuid("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    /** Content-addressed prefix `{hash[0:2]}/{hash}`; variants live at `{storageKey}-{320|640|1200}.webp`. */
    storageKey: text("storage_key").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    alt: text("alt").notNull(),
    sort: integer("sort").notNull().default(0),
    isPrimary: boolean("is_primary").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("product_image_product_id_sort_idx").on(table.productId, table.sort),
    index("product_image_storage_key_idx").on(table.storageKey),
    uniqueIndex("product_image_one_primary_per_product_idx")
      .on(table.productId)
      .where(sql`${table.isPrimary} = true`),
    check("product_image_dimensions_positive_chk", sql`${table.width} > 0 AND ${table.height} > 0`),
    check("product_image_sort_non_negative_chk", sql`${table.sort} >= 0`),
  ],
);

export const importBatchStatusEnum = pgEnum("import_batch_status", [
  "uploaded",
  "mapped",
  "validated",
  "applied",
  "failed",
]);

export type ImportBatchStatus =
  (typeof importBatchStatusEnum.enumValues)[number];

export const importRowStatusEnum = pgEnum("import_row_status", [
  "ok",
  "error",
  "quarantine",
  "skipped",
]);

export type ImportRowStatus = (typeof importRowStatusEnum.enumValues)[number];

export const importBatch = pgTable(
  "import_batch",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    fileHash: text("file_hash").notNull(),
    filename: text("filename").notNull(),
    encoding: text("encoding").notNull().default("utf-8"),
    delimiter: text("delimiter").notNull().default(","),
    headers: jsonb("headers").$type<string[]>().notNull().default([]),
    status: importBatchStatusEnum("status").notNull().default("uploaded"),
    mapping: jsonb("mapping")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    stats: jsonb("stats")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
  },
  (table) => [
    index("import_batch_status_created_at_idx").on(
      table.status,
      table.createdAt,
    ),
    index("import_batch_file_hash_idx").on(table.fileHash),
  ],
);

export const importRow = pgTable(
  "import_row",
  {
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatch.id, { onDelete: "cascade" }),
    rowNo: integer("row_no").notNull(),
    /** Minimized raw data: contains ONLY mapped columns (never unmapped columns like phone/PII, F2-06 AC-18). */
    raw: jsonb("raw").$type<Record<string, string>>().notNull().default({}),
    normalized: jsonb("normalized").$type<Record<string, unknown> | null>(),
    status: importRowStatusEnum("status").notNull().default("ok"),
    errors: jsonb("errors")
      .$type<Array<{ field: string; message: string }>>()
      .notNull()
      .default([]),
  },
  (table) => [
    primaryKey({ columns: [table.batchId, table.rowNo] }),
    index("import_row_batch_status_idx").on(table.batchId, table.status),
  ],
);

export type CategoryRow = typeof category.$inferSelect;
export type BrandRow = typeof brand.$inferSelect;
export type ProductRow = typeof product.$inferSelect;
export type ProductImageRow = typeof productImage.$inferSelect;
export type ImportBatchRow = typeof importBatch.$inferSelect;
export type ImportRowRow = typeof importRow.$inferSelect;
