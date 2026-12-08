import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import {
  listProductsFilterSchema,
  type BrandDto,
  type CatalogError,
  type CategoryDto,
  type ImportBatchDto,
  type ImportBatchStats,
  type ImportMappingPayload,
  type ListProductsFilter,
  type ProductDto,
  type ProductImageDto,
  type ProductListDto,
} from "./dto";
import { buildImportErrorsCsv } from "./import-parser";
import {
  brand,
  category,
  importBatch,
  importRow,
  product,
  productImage,
} from "./schema";

function mapCategoryRow(row: typeof category.$inferSelect): CategoryDto {
  return {
    id: row.id,
    parentId: row.parentId,
    slug: row.slug,
    name: row.name,
    sort: row.sort,
    sellable: row.sellable,
    requiresReview: row.requiresReview,
    published: row.published,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapBrandRow(row: typeof brand.$inferSelect): BrandDto {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function authorizeCatalogRead(actor: Actor): Result<void, CatalogError> {
  // Any active staff member can read catalog metadata (categories/brands/products) for admin & stock review
  if (actor.realm !== "staff") {
    return err({
      code: "FORBIDDEN",
      message: "Você não tem permissão para consultar o catálogo administrativo.",
    });
  }
  return ok(undefined);
}

export async function listCategories(
  actor: Actor,
  deps?: { db?: DbExecutor },
): Promise<Result<CategoryDto[], CatalogError>> {
  const authz = authorizeCatalogRead(actor);
  if (isErr(authz)) {
    return authz;
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(category)
    .orderBy(asc(category.sort), asc(category.name));

  return ok(rows.map(mapCategoryRow));
}

export async function listBrands(
  actor: Actor,
  deps?: { db?: DbExecutor },
): Promise<Result<BrandDto[], CatalogError>> {
  const authz = authorizeCatalogRead(actor);
  if (isErr(authz)) {
    return authz;
  }

  const db = deps?.db ?? getDb();
  const rows = await db.select().from(brand).orderBy(asc(brand.name));

  return ok(rows.map(mapBrandRow));
}

export async function getProductById(
  actor: Actor,
  productId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<ProductDto | null, CatalogError>> {
  const authz = authorizeCatalogRead(actor);
  if (isErr(authz)) {
    return authz;
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      product,
      categoryName: category.name,
      categorySellable: category.sellable,
      categoryRequiresReview: category.requiresReview,
      categoryPublished: category.published,
      brandName: brand.name,
    })
    .from(product)
    .innerJoin(category, eq(product.categoryId, category.id))
    .leftJoin(brand, eq(product.brandId, brand.id))
    .where(eq(product.id, productId))
    .limit(1);

  if (!row) {
    return ok(null);
  }

  return ok({
    id: row.product.id,
    slug: row.product.slug,
    name: row.product.name,
    description: row.product.description,
    categoryId: row.product.categoryId,
    categoryName: row.categoryName,
    categorySellable: row.categorySellable,
    categoryRequiresReview: row.categoryRequiresReview,
    categoryPublished: row.categoryPublished,
    brandId: row.product.brandId,
    brandName: row.brandName ?? null,
    ean: row.product.ean,
    sku: row.product.sku,
    trierCode: row.product.trierCode,
    priceCents: row.product.priceCents,
    promoPriceCents: row.product.promoPriceCents,
    promoStartsAt: row.product.promoStartsAt
      ? row.product.promoStartsAt.toISOString()
      : null,
    promoEndsAt: row.product.promoEndsAt
      ? row.product.promoEndsAt.toISOString()
      : null,
    maxPerCart: row.product.maxPerCart,
    status: row.product.status,
    quarantineReason: row.product.quarantineReason,
    reviewedBy: row.product.reviewedBy,
    reviewedAt: row.product.reviewedAt
      ? row.product.reviewedAt.toISOString()
      : null,
    publishedOnce: row.product.publishedOnce,
    createdBy: row.product.createdBy,
    createdAt: row.product.createdAt.toISOString(),
    updatedAt: row.product.updatedAt.toISOString(),
  });
}

export async function listProducts(
  actor: Actor,
  rawFilter?: ListProductsFilter,
  deps?: { db?: DbExecutor },
): Promise<Result<ProductListDto, CatalogError>> {
  const authz = authorizeCatalogRead(actor);
  if (isErr(authz)) {
    return authz;
  }

  const parsed = listProductsFilterSchema.safeParse(rawFilter ?? {});
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Filtros de busca inválidos.",
    });
  }

  const filter = parsed.data;
  const db = deps?.db ?? getDb();
  const conditions: SQL[] = [];

  if (filter.status && filter.status !== "all") {
    conditions.push(eq(product.status, filter.status));
  } else if (!filter.status) {
    // Archived products are hidden from operational lists unless explicitly filtered
    conditions.push(ne(product.status, "archived"));
  }

  if (filter.categoryId) {
    conditions.push(eq(product.categoryId, filter.categoryId));
  }

  if (filter.brandId) {
    conditions.push(eq(product.brandId, filter.brandId));
  }

  const searchTerm = filter.query?.trim() ?? "";
  if (searchTerm.length > 0) {
    const searchClauses: SQL[] = [
      // Full-text search on search_vector (accent-insensitive via immutable_unaccent, F2-02 AC-9)
      sql`${product.searchVector} @@ plainto_tsquery('portuguese', public.immutable_unaccent(${searchTerm}))`,
      // Exact equality lookup on indexed EAN / SKU
      eq(product.ean, searchTerm),
      eq(product.sku, searchTerm),
    ];

    if (/^\d{1,9}$/.test(searchTerm)) {
      searchClauses.push(eq(product.trierCode, Number(searchTerm)));
    }

    const combined = or(...searchClauses);
    if (combined) {
      conditions.push(combined);
    }
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (filter.page - 1) * filter.pageSize;

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(product)
    .where(whereClause);

  const total = countRow?.count ?? 0;

  const orderByClauses =
    searchTerm.length > 0
      ? [
          desc(
            sql`ts_rank(${product.searchVector}, plainto_tsquery('portuguese', public.immutable_unaccent(${searchTerm})))`,
          ),
          desc(product.updatedAt),
        ]
      : [desc(product.updatedAt), asc(product.name)];

  const rows = await db
    .select({
      product,
      categoryName: category.name,
      categorySellable: category.sellable,
      categoryRequiresReview: category.requiresReview,
      categoryPublished: category.published,
      brandName: brand.name,
    })
    .from(product)
    .innerJoin(category, eq(product.categoryId, category.id))
    .leftJoin(brand, eq(product.brandId, brand.id))
    .where(whereClause)
    .orderBy(...orderByClauses)
    .limit(filter.pageSize)
    .offset(offset);

  const items: ProductDto[] = rows.map((row) => ({
    id: row.product.id,
    slug: row.product.slug,
    name: row.product.name,
    description: row.product.description,
    categoryId: row.product.categoryId,
    categoryName: row.categoryName,
    categorySellable: row.categorySellable,
    categoryRequiresReview: row.categoryRequiresReview,
    categoryPublished: row.categoryPublished,
    brandId: row.product.brandId,
    brandName: row.brandName ?? null,
    ean: row.product.ean,
    sku: row.product.sku,
    trierCode: row.product.trierCode,
    priceCents: row.product.priceCents,
    promoPriceCents: row.product.promoPriceCents,
    promoStartsAt: row.product.promoStartsAt
      ? row.product.promoStartsAt.toISOString()
      : null,
    promoEndsAt: row.product.promoEndsAt
      ? row.product.promoEndsAt.toISOString()
      : null,
    maxPerCart: row.product.maxPerCart,
    status: row.product.status,
    quarantineReason: row.product.quarantineReason,
    reviewedBy: row.product.reviewedBy,
    reviewedAt: row.product.reviewedAt
      ? row.product.reviewedAt.toISOString()
      : null,
    publishedOnce: row.product.publishedOnce,
    createdBy: row.product.createdBy,
    createdAt: row.product.createdAt.toISOString(),
    updatedAt: row.product.updatedAt.toISOString(),
  }));

  return ok({
    items,
    total,
    page: filter.page,
    pageSize: filter.pageSize,
    totalPages: Math.max(1, Math.ceil(total / filter.pageSize)),
  });
}

export async function listProductImages(
  actor: Actor,
  productId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<ProductImageDto[], CatalogError>> {
  const authz = authorizeCatalogRead(actor);
  if (isErr(authz)) {
    return authz;
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(productImage)
    .where(eq(productImage.productId, productId))
    .orderBy(asc(productImage.sort), asc(productImage.createdAt));

  return ok(
    rows.map((row) => ({
      id: row.id,
      productId: row.productId,
      storageKey: row.storageKey,
      width: row.width,
      height: row.height,
      alt: row.alt,
      sort: row.sort,
      isPrimary: row.isPrimary,
      createdAt: row.createdAt.toISOString(),
    })),
  );
}

export interface ReviewableCatalogProductDto {
  id: string;
  name: string;
  ean: string | null;
  sku: string | null;
  categoryId: string;
  categoryName: string;
  primaryImageStorageKey: string | null;
  primaryImageAlt: string | null;
  primaryImageWidth: number | null;
  primaryImageHeight: number | null;
}

export interface ListReviewableCatalogProductsInput {
  query?: string;
  categoryId?: string;
  includeProductIds?: readonly string[];
  excludeProductIds?: readonly string[];
  cursor?: { name: string; id: string } | null;
  limit?: number;
}

/**
 * Cursor-paginated `(name, id)` listing of `draft` and `published` products
 * for the F2-05 stock review module (keeps `modules/catalog/schema.ts` private).
 */
export async function listProductsForStockReview(
  actor: Actor,
  input: ListReviewableCatalogProductsInput,
  deps?: { db?: DbExecutor },
): Promise<
  Result<
    {
      items: ReviewableCatalogProductDto[];
      nextCursor: { name: string; id: string } | null;
    },
    CatalogError
  >
> {
  if (actor.realm !== "staff") {
    return err({
      code: "FORBIDDEN",
      message: "Acesso restrito à equipe autorizada.",
    });
  }

  const db = deps?.db ?? getDb();
  const limit = Math.min(Math.max(1, input.limit ?? 50), 200);
  const conditions: SQL[] = [inArray(product.status, ["draft", "published"])];

  if (input.categoryId) {
    conditions.push(eq(product.categoryId, input.categoryId));
  }

  if (input.includeProductIds !== undefined) {
    if (input.includeProductIds.length === 0) {
      return ok({ items: [], nextCursor: null });
    }
    conditions.push(inArray(product.id, [...input.includeProductIds]));
  }

  if (input.excludeProductIds && input.excludeProductIds.length > 0) {
    conditions.push(notInArray(product.id, [...input.excludeProductIds]));
  }

  const searchTerm = input.query?.trim() ?? "";
  if (searchTerm.length > 0) {
    const searchClauses: SQL[] = [
      sql`${product.searchVector} @@ plainto_tsquery('portuguese', public.immutable_unaccent(${searchTerm}))`,
      eq(product.ean, searchTerm),
      eq(product.sku, searchTerm),
    ];
    const combined = or(...searchClauses);
    if (combined) {
      conditions.push(combined);
    }
  }

  if (input.cursor) {
    const cursorClause = or(
      gt(product.name, input.cursor.name),
      and(eq(product.name, input.cursor.name), gt(product.id, input.cursor.id)),
    );
    if (cursorClause) {
      conditions.push(cursorClause);
    }
  }

  const rows = await db
    .select({
      id: product.id,
      name: product.name,
      ean: product.ean,
      sku: product.sku,
      categoryId: product.categoryId,
      categoryName: category.name,
      primaryImageStorageKey: productImage.storageKey,
      primaryImageAlt: productImage.alt,
      primaryImageWidth: productImage.width,
      primaryImageHeight: productImage.height,
    })
    .from(product)
    .innerJoin(category, eq(product.categoryId, category.id))
    .leftJoin(
      productImage,
      and(
        eq(productImage.productId, product.id),
        eq(productImage.isPrimary, true),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(product.name), asc(product.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];

  return ok({
    items: pageRows.map((r) => ({
      id: r.id,
      name: r.name,
      ean: r.ean,
      sku: r.sku,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      primaryImageStorageKey: r.primaryImageStorageKey ?? null,
      primaryImageAlt: r.primaryImageAlt ?? null,
      primaryImageWidth: r.primaryImageWidth ?? null,
      primaryImageHeight: r.primaryImageHeight ?? null,
    })),
    nextCursor: hasMore && last ? { name: last.name, id: last.id } : null,
  });
}

function mapImportBatch(row: typeof importBatch.$inferSelect): ImportBatchDto {
  return {
    id: row.id,
    fileHash: row.fileHash,
    filename: row.filename,
    encoding: row.encoding,
    delimiter: row.delimiter,
    headers: row.headers,
    status: row.status,
    mapping: (row.mapping ?? {}) as Partial<ImportMappingPayload>,
    stats: (row.stats ?? {}) as Partial<ImportBatchStats>,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
  };
}

export async function listImportBatches(
  actor: Actor,
  deps?: { db?: DbExecutor },
): Promise<Result<ImportBatchDto[], CatalogError>> {
  const authz = authorize(actor, "catalog.import_csv");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(importBatch)
    .orderBy(desc(importBatch.createdAt))
    .limit(20);

  return ok(rows.map(mapImportBatch));
}

export async function exportImportBatchErrorsCsv(
  actor: Actor,
  batchId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<{ filename: string; csv: string; errorCount: number }, CatalogError>> {
  const authz = authorize(actor, "catalog.import_csv");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select({
      rowNo: importRow.rowNo,
      errors: importRow.errors,
    })
    .from(importRow)
    .where(
      and(
        eq(importRow.batchId, batchId),
        inArray(importRow.status, ["error", "skipped"]),
      ),
    )
    .orderBy(asc(importRow.rowNo));

  const flatErrors: Array<{ rowNo: number; field: string; message: string }> =
    [];
  for (const r of rows) {
    for (const e of r.errors) {
      flatErrors.push({ rowNo: r.rowNo, field: e.field, message: e.message });
    }
  }

  return ok({
    filename: `erros-importacao-${batchId.slice(0, 8)}.csv`,
    csv: buildImportErrorsCsv(flatErrors),
    errorCount: flatErrors.length,
  });
}

export async function listQuarantinedProducts(
  actor: Actor,
  deps?: { db?: DbExecutor },
): Promise<Result<ProductDto[], CatalogError>> {
  const authz = authorize(actor, "product.approve_quarantine");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const res = await listProducts(
    actor,
    { status: "quarantined", page: 1, pageSize: 100 },
    deps,
  );
  if (isErr(res)) {
    return res;
  }
  return ok(res.value.items);
}

/**
 * Checks whether at least one active, sellable category exists (F2-08 readiness item 4).
 */
export async function hasSellableCategory(deps?: {
  db?: DbExecutor;
}): Promise<boolean> {
  const db = deps?.db ?? getDb();
  const rows = await db
    .select({ id: category.id })
    .from(category)
    .where(eq(category.sellable, true))
    .limit(1);

  return rows.length > 0;
}

/**
 * Checks whether at least one published product with at least one image exists (F2-08 readiness item 5).
 */
export async function hasPublishedProductWithImage(deps?: {
  db?: DbExecutor;
}): Promise<boolean> {
  const db = deps?.db ?? getDb();
  const rows = await db
    .select({ id: product.id })
    .from(product)
    .innerJoin(productImage, eq(productImage.productId, product.id))
    .where(eq(product.status, "published"))
    .limit(1);

  return rows.length > 0;
}

export interface ProductForOrderDto {
  id: string;
  name: string;
  ean: string | null;
  trierCode: string | null;
  status: ProductDto["status"];
  categorySellable: boolean;
  effectivePriceCents: number;
  maxPerCart: number;
}

/**
 * Loads authoritative product metadata and effective price (applying active promo window)
 * for `createOrder` inside the order transaction (F3a-01, AGENTS.md Invariant 8).
 */
export async function getProductsForOrder(
  productIds: readonly string[],
  now: Date,
  deps?: { db?: DbExecutor },
): Promise<Map<string, ProductForOrderDto>> {
  const uniqueIds = Array.from(new Set(productIds));
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select({
      id: product.id,
      name: product.name,
      ean: product.ean,
      trierCode: product.trierCode,
      status: product.status,
      priceCents: product.priceCents,
      promoPriceCents: product.promoPriceCents,
      promoStartsAt: product.promoStartsAt,
      promoEndsAt: product.promoEndsAt,
      maxPerCart: product.maxPerCart,
      categorySellable: category.sellable,
    })
    .from(product)
    .innerJoin(category, eq(category.id, product.categoryId))
    .where(inArray(product.id, uniqueIds));

  const result = new Map<string, ProductForOrderDto>();
  for (const r of rows) {
    const promoActive =
      r.promoPriceCents !== null &&
      (!r.promoStartsAt || r.promoStartsAt <= now) &&
      (!r.promoEndsAt || r.promoEndsAt >= now);
    result.set(r.id, {
      id: r.id,
      name: r.name,
      ean: r.ean,
      trierCode: r.trierCode !== null ? String(r.trierCode) : null,
      status: r.status,
      categorySellable: r.categorySellable,
      effectivePriceCents: promoActive ? r.promoPriceCents! : r.priceCents,
      maxPerCart: r.maxPerCart,
    });
  }
  return result;
}

export {
  getPublicCategoryBySlug,
  getPublicProductBySlug,
  getPublicProductsForCart,
  listPublicBrands,
  listPublicCategories,
  listPublicProducts,
  listPublicSitemapData,
  searchPublicProducts,
  type ListPublicProductsInput,
  type PublicQueryDeps,
} from "./public-queries";
