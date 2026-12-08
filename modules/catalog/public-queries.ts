import "server-only";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { systemClock, type Clock } from "@/lib/time";
import {
  MAX_SEARCH_QUERY_LENGTH,
  resolveEffectivePrice,
  sanitizeSearchQuery,
  type PublicBrandDto,
  type PublicCartProductDto,
  type PublicCategoryDto,
  type PublicProductCardDto,
  type PublicProductDetailDto,
  type PublicProductListDto,
  type PublicProductSort,
  type PublicSitemapDataDto,
} from "./public-dto";
import { brand, category, product, productImage } from "./schema";

export interface PublicQueryDeps {
  db?: DbExecutor;
  clock?: Clock;
}

const PUBLIC_PAGE_SIZE = 24;

function visibleProductPredicate(): SQL {
  return and(
    eq(product.status, "published"),
    eq(category.published, true),
    eq(category.sellable, true),
  )!;
}

async function runCached<T>(
  keyParts: string[],
  tags: string[],
  fn: () => Promise<T>,
  skipCache: boolean,
): Promise<T> {
  if (skipCache) {
    return fn();
  }
  try {
    const cached = unstable_cache(fn, keyParts, { tags, revalidate: 60 });
    return await cached();
  } catch {
    return fn();
  }
}

export async function listPublicCategories(
  deps?: PublicQueryDeps,
): Promise<PublicCategoryDto[]> {
  const query = async () => {
    const db = deps?.db ?? getDb();
    const rows = await db
      .select({
        id: category.id,
        parentId: category.parentId,
        slug: category.slug,
        name: category.name,
        sort: category.sort,
      })
      .from(category)
      .where(and(eq(category.published, true), eq(category.sellable, true)))
      .orderBy(asc(category.sort), asc(category.name));
    return rows;
  };

  return runCached(
    ["public_catalog_categories"],
    ["catalog"],
    query,
    Boolean(deps?.db),
  );
}

export async function getPublicCategoryBySlug(
  slug: string,
  deps?: PublicQueryDeps,
): Promise<PublicCategoryDto | null> {
  const query = async () => {
    const db = deps?.db ?? getDb();
    const [row] = await db
      .select({
        id: category.id,
        parentId: category.parentId,
        slug: category.slug,
        name: category.name,
        sort: category.sort,
      })
      .from(category)
      .where(
        and(
          eq(category.slug, slug),
          eq(category.published, true),
          eq(category.sellable, true),
        ),
      )
      .limit(1);
    return row ?? null;
  };

  return runCached(
    ["public_catalog_category", slug],
    ["catalog"],
    query,
    Boolean(deps?.db),
  );
}

export async function listPublicBrands(
  deps?: PublicQueryDeps,
): Promise<PublicBrandDto[]> {
  const query = async () => {
    const db = deps?.db ?? getDb();
    return db
      .select({
        id: brand.id,
        slug: brand.slug,
        name: brand.name,
      })
      .from(brand)
      .orderBy(asc(brand.name));
  };

  return runCached(
    ["public_catalog_brands"],
    ["catalog"],
    query,
    Boolean(deps?.db),
  );
}

export interface ListPublicProductsInput {
  categorySlug?: string;
  brandSlug?: string;
  sort?: PublicProductSort;
  page?: number;
}

export async function listPublicProducts(
  input: ListPublicProductsInput = {},
  deps?: PublicQueryDeps,
): Promise<PublicProductListDto> {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const sort: PublicProductSort = input.sort ?? "name_asc";

  const query = async (): Promise<PublicProductListDto> => {
    const db = deps?.db ?? getDb();
    const now = (deps?.clock ?? systemClock).now();
    const conditions: SQL[] = [visibleProductPredicate()];

    if (input.categorySlug) {
      // Include category and its direct sellable/published children (max 2 levels)
      const [cat] = await db
        .select({ id: category.id })
        .from(category)
        .where(
          and(
            eq(category.slug, input.categorySlug),
            eq(category.published, true),
            eq(category.sellable, true),
          ),
        )
        .limit(1);

      if (!cat) {
        return {
          items: [],
          total: 0,
          page,
          pageSize: PUBLIC_PAGE_SIZE,
          totalPages: 1,
        };
      }

      const childCats = await db
        .select({ id: category.id })
        .from(category)
        .where(
          and(
            eq(category.parentId, cat.id),
            eq(category.published, true),
            eq(category.sellable, true),
          ),
        );
      const catIds = [cat.id, ...childCats.map((c) => c.id)];
      conditions.push(inArray(product.categoryId, catIds));
    }

    if (input.brandSlug) {
      const [br] = await db
        .select({ id: brand.id })
        .from(brand)
        .where(eq(brand.slug, input.brandSlug))
        .limit(1);
      if (!br) {
        return {
          items: [],
          total: 0,
          page,
          pageSize: PUBLIC_PAGE_SIZE,
          totalPages: 1,
        };
      }
      conditions.push(eq(product.brandId, br.id));
    }

    const whereClause = and(...conditions);

    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(product)
      .innerJoin(category, eq(product.categoryId, category.id))
      .where(whereClause);

    const total = countRow?.count ?? 0;
    const offset = (page - 1) * PUBLIC_PAGE_SIZE;

    const orderBy =
      sort === "price_asc"
        ? [asc(product.priceCents), asc(product.name)]
        : sort === "price_desc"
          ? [desc(product.priceCents), asc(product.name)]
          : [asc(product.name), asc(product.id)];

    const rows = await db
      .select({
        id: product.id,
        slug: product.slug,
        name: product.name,
        priceCents: product.priceCents,
        promoPriceCents: product.promoPriceCents,
        promoStartsAt: product.promoStartsAt,
        promoEndsAt: product.promoEndsAt,
        categorySlug: category.slug,
        categoryName: category.name,
        brandName: brand.name,
        imageStorageKey: productImage.storageKey,
        imageWidth: productImage.width,
        imageHeight: productImage.height,
        imageAlt: productImage.alt,
      })
      .from(product)
      .innerJoin(category, eq(product.categoryId, category.id))
      .leftJoin(brand, eq(product.brandId, brand.id))
      .leftJoin(
        productImage,
        and(
          eq(productImage.productId, product.id),
          eq(productImage.isPrimary, true),
        ),
      )
      .where(whereClause)
      .orderBy(...orderBy)
      .limit(PUBLIC_PAGE_SIZE)
      .offset(offset);

    const items: PublicProductCardDto[] = rows.map((row) => {
      const pricing = resolveEffectivePrice({
        priceCents: row.priceCents,
        promoPriceCents: row.promoPriceCents,
        promoStartsAt: row.promoStartsAt,
        promoEndsAt: row.promoEndsAt,
        now,
      });

      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        categorySlug: row.categorySlug,
        categoryName: row.categoryName,
        brandName: row.brandName ?? null,
        priceCents: row.priceCents,
        effectivePriceCents: pricing.effectivePriceCents,
        hasActivePromo: pricing.hasActivePromo,
        primaryImage:
          row.imageStorageKey && row.imageWidth && row.imageHeight
            ? {
                storageKey: row.imageStorageKey,
                width: row.imageWidth,
                height: row.imageHeight,
                alt: row.imageAlt ?? row.name,
                isPrimary: true,
              }
            : null,
      };
    });

    return {
      items,
      total,
      page,
      pageSize: PUBLIC_PAGE_SIZE,
      totalPages: Math.max(1, Math.ceil(total / PUBLIC_PAGE_SIZE)),
    };
  };

  return runCached(
    [
      "public_catalog_list",
      input.categorySlug ?? "",
      input.brandSlug ?? "",
      sort,
      String(page),
    ],
    ["catalog"],
    query,
    Boolean(deps?.db || deps?.clock),
  );
}

export async function getPublicProductBySlug(
  slug: string,
  deps?: PublicQueryDeps,
): Promise<PublicProductDetailDto | null> {
  const query = async (): Promise<PublicProductDetailDto | null> => {
    const db = deps?.db ?? getDb();
    const now = (deps?.clock ?? systemClock).now();

    const [row] = await db
      .select({
        id: product.id,
        slug: product.slug,
        name: product.name,
        description: product.description,
        ean: product.ean,
        priceCents: product.priceCents,
        promoPriceCents: product.promoPriceCents,
        promoStartsAt: product.promoStartsAt,
        promoEndsAt: product.promoEndsAt,
        updatedAt: product.updatedAt,
        categorySlug: category.slug,
        categoryName: category.name,
        brandName: brand.name,
      })
      .from(product)
      .innerJoin(category, eq(product.categoryId, category.id))
      .leftJoin(brand, eq(product.brandId, brand.id))
      .where(and(eq(product.slug, slug), visibleProductPredicate()))
      .limit(1);

    if (!row) {
      return null;
    }

    const images = await db
      .select({
        storageKey: productImage.storageKey,
        width: productImage.width,
        height: productImage.height,
        alt: productImage.alt,
        isPrimary: productImage.isPrimary,
      })
      .from(productImage)
      .where(eq(productImage.productId, row.id))
      .orderBy(desc(productImage.isPrimary), asc(productImage.sort));

    const pricing = resolveEffectivePrice({
      priceCents: row.priceCents,
      promoPriceCents: row.promoPriceCents,
      promoStartsAt: row.promoStartsAt,
      promoEndsAt: row.promoEndsAt,
      now,
    });

    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      categorySlug: row.categorySlug,
      categoryName: row.categoryName,
      brandName: row.brandName ?? null,
      ean: row.ean,
      priceCents: row.priceCents,
      effectivePriceCents: pricing.effectivePriceCents,
      hasActivePromo: pricing.hasActivePromo,
      images,
      updatedAt: row.updatedAt.toISOString(),
    };
  };

  return runCached(
    ["public_catalog_product", slug],
    ["catalog", `product:${slug}`],
    query,
    Boolean(deps?.db || deps?.clock),
  );
}

/**
 * Public search (F2-07 AC-4):
 * - Primary: `websearch_to_tsquery('portuguese', public.immutable_unaccent(q))` ordered by `ts_rank`.
 * - Typo fallback: pg_trgm `%` / `word_similarity` on `product.name` (matches `product_name_trgm_idx`).
 * - Max 24 results, strictly published + sellable + published category.
 */
export async function searchPublicProducts(
  rawQuery: string,
  deps?: PublicQueryDeps,
): Promise<PublicProductCardDto[]> {
  const q = sanitizeSearchQuery(rawQuery);
  if (q.length === 0 || q.length > MAX_SEARCH_QUERY_LENGTH) {
    return [];
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const selectFields = {
    id: product.id,
    slug: product.slug,
    name: product.name,
    priceCents: product.priceCents,
    promoPriceCents: product.promoPriceCents,
    promoStartsAt: product.promoStartsAt,
    promoEndsAt: product.promoEndsAt,
    categorySlug: category.slug,
    categoryName: category.name,
    brandName: brand.name,
    imageStorageKey: productImage.storageKey,
    imageWidth: productImage.width,
    imageHeight: productImage.height,
    imageAlt: productImage.alt,
  };

  let rows = await db
    .select(selectFields)
    .from(product)
    .innerJoin(category, eq(product.categoryId, category.id))
    .leftJoin(brand, eq(product.brandId, brand.id))
    .leftJoin(
      productImage,
      and(
        eq(productImage.productId, product.id),
        eq(productImage.isPrimary, true),
      ),
    )
    .where(
      and(
        visibleProductPredicate(),
        sql`${product.searchVector} @@ websearch_to_tsquery('portuguese', public.immutable_unaccent(${q}))`,
      ),
    )
    .orderBy(
      desc(
        sql`ts_rank(${product.searchVector}, websearch_to_tsquery('portuguese', public.immutable_unaccent(${q})))`,
      ),
      asc(product.name),
    )
    .limit(PUBLIC_PAGE_SIZE);

  // Trigram typo fallback using exact indexed column `product.name` (AC-4: "shampo" -> "Shampoo")
  if (rows.length === 0 && q.length >= 3) {
    rows = await db
      .select(selectFields)
      .from(product)
      .innerJoin(category, eq(product.categoryId, category.id))
      .leftJoin(brand, eq(product.brandId, brand.id))
      .leftJoin(
        productImage,
        and(
          eq(productImage.productId, product.id),
          eq(productImage.isPrimary, true),
        ),
      )
      .where(
        and(
          visibleProductPredicate(),
          sql`(${product.name} % ${q} OR word_similarity(${q}, ${product.name}) > 0.45)`,
        ),
      )
      .orderBy(
        desc(sql`greatest(similarity(${product.name}, ${q}), word_similarity(${q}, ${product.name}))`),
        asc(product.name),
      )
      .limit(PUBLIC_PAGE_SIZE);
  }

  return rows.map((row) => {
    const pricing = resolveEffectivePrice({
      priceCents: row.priceCents,
      promoPriceCents: row.promoPriceCents,
      promoStartsAt: row.promoStartsAt,
      promoEndsAt: row.promoEndsAt,
      now,
    });

    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      categorySlug: row.categorySlug,
      categoryName: row.categoryName,
      brandName: row.brandName ?? null,
      priceCents: row.priceCents,
      effectivePriceCents: pricing.effectivePriceCents,
      hasActivePromo: pricing.hasActivePromo,
      primaryImage:
        row.imageStorageKey && row.imageWidth && row.imageHeight
          ? {
              storageKey: row.imageStorageKey,
              width: row.imageWidth,
              height: row.imageHeight,
              alt: row.imageAlt ?? row.name,
              isPrimary: true,
            }
          : null,
    };
  });
}

export async function listPublicSitemapData(
  deps?: PublicQueryDeps,
): Promise<PublicSitemapDataDto> {
  const db = deps?.db ?? getDb();
  const [cats, prods] = await Promise.all([
    db
      .select({ slug: category.slug, updatedAt: category.updatedAt })
      .from(category)
      .where(and(eq(category.published, true), eq(category.sellable, true)))
      .orderBy(asc(category.slug)),
    db
      .select({ slug: product.slug, updatedAt: product.updatedAt })
      .from(product)
      .innerJoin(category, eq(product.categoryId, category.id))
      .where(visibleProductPredicate())
      .orderBy(asc(product.slug)),
  ]);

  return {
    categories: cats.map((c) => ({
      slug: c.slug,
      updatedAt: c.updatedAt.toISOString(),
    })),
    products: prods.map((p) => ({
      slug: p.slug,
      updatedAt: p.updatedAt.toISOString(),
    })),
  };
}

/**
 * Loads currently visible (published + sellable + published category) products by ID
 * for server-side cart quoting (`quoteCart`, F3a-03). Always uncached to ensure fresh prices.
 */
export async function getPublicProductsForCart(
  productIds: readonly string[],
  deps?: PublicQueryDeps,
): Promise<Map<string, PublicCartProductDto>> {
  const uniqueIds = Array.from(new Set(productIds));
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const rows = await db
    .select({
      id: product.id,
      slug: product.slug,
      name: product.name,
      priceCents: product.priceCents,
      promoPriceCents: product.promoPriceCents,
      promoStartsAt: product.promoStartsAt,
      promoEndsAt: product.promoEndsAt,
      maxPerCart: product.maxPerCart,
      imageStorageKey: productImage.storageKey,
      imageWidth: productImage.width,
      imageHeight: productImage.height,
      imageAlt: productImage.alt,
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
    .where(and(visibleProductPredicate(), inArray(product.id, uniqueIds)));

  const result = new Map<string, PublicCartProductDto>();
  for (const row of rows) {
    const pricing = resolveEffectivePrice({
      priceCents: row.priceCents,
      promoPriceCents: row.promoPriceCents,
      promoStartsAt: row.promoStartsAt,
      promoEndsAt: row.promoEndsAt,
      now,
    });

    result.set(row.id, {
      id: row.id,
      slug: row.slug,
      name: row.name,
      priceCents: row.priceCents,
      effectivePriceCents: pricing.effectivePriceCents,
      hasActivePromo: pricing.hasActivePromo,
      maxPerCart: row.maxPerCart,
      primaryImage:
        row.imageStorageKey && row.imageWidth && row.imageHeight
          ? {
              storageKey: row.imageStorageKey,
              width: row.imageWidth,
              height: row.imageHeight,
              alt: row.imageAlt ?? row.name,
              isPrimary: true,
            }
          : null,
    });
  }

  return result;
}
