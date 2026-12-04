export interface PublicCategoryDto {
  id: string;
  parentId: string | null;
  slug: string;
  name: string;
  sort: number;
}

export interface PublicBrandDto {
  id: string;
  slug: string;
  name: string;
}

export interface PublicProductImageDto {
  storageKey: string;
  width: number;
  height: number;
  alt: string;
  isPrimary: boolean;
}

/**
 * Public catalog card DTO (F2-07):
 * Strictly excludes internal fields (`trierCode`, `sku`, `createdBy`, `reviewedBy`, `quarantineReason`, `status`)
 * and NEVER carries numeric stock counts.
 */
export interface PublicProductCardDto {
  id: string;
  slug: string;
  name: string;
  categorySlug: string;
  categoryName: string;
  brandName: string | null;
  priceCents: number;
  effectivePriceCents: number;
  hasActivePromo: boolean;
  primaryImage: PublicProductImageDto | null;
}

/**
 * Public cart item lookup DTO (F3a-03):
 * Returned by `getPublicProductsForCart` for server-side cart quoting.
 */
export interface PublicCartProductDto {
  id: string;
  slug: string;
  name: string;
  priceCents: number;
  effectivePriceCents: number;
  hasActivePromo: boolean;
  maxPerCart: number;
  primaryImage: PublicProductImageDto | null;
}

export interface PublicProductDetailDto {
  id: string;
  slug: string;
  name: string;
  description: string;
  categorySlug: string;
  categoryName: string;
  brandName: string | null;
  ean: string | null;
  priceCents: number;
  effectivePriceCents: number;
  hasActivePromo: boolean;
  images: PublicProductImageDto[];
  updatedAt: string;
}

export type PublicProductSort = "name_asc" | "price_asc" | "price_desc";

export interface PublicProductListDto {
  items: PublicProductCardDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PublicSitemapDataDto {
  categories: Array<{ slug: string; updatedAt: string }>;
  products: Array<{ slug: string; updatedAt: string }>;
}

export const MAX_SEARCH_QUERY_LENGTH = 80;
export const MAX_PUBLIC_LISTING_PAGE = 200;

export function normalizePublicListingParams(input: {
  rawPage?: string;
  rawSort?: string;
  rawCategory?: string;
  rawBrand?: string;
  validCategorySlugs: ReadonlySet<string>;
  validBrandSlugs: ReadonlySet<string>;
}):
  | {
      valid: true;
      page: number;
      sort: PublicProductSort;
      categorySlug?: string;
      brandSlug?: string;
    }
  | { valid: false; reason: "invalid_page" } {
  let page = 1;
  if (input.rawPage !== undefined && input.rawPage !== "") {
    if (!/^\d+$/.test(input.rawPage)) {
      return { valid: false, reason: "invalid_page" };
    }
    const parsed = Number(input.rawPage);
    if (
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > MAX_PUBLIC_LISTING_PAGE
    ) {
      return { valid: false, reason: "invalid_page" };
    }
    page = parsed;
  }

  const sort: PublicProductSort =
    input.rawSort === "price_asc" || input.rawSort === "price_desc"
      ? input.rawSort
      : "name_asc";

  const categorySlug =
    input.rawCategory && input.validCategorySlugs.has(input.rawCategory)
      ? input.rawCategory
      : undefined;
  const brandSlug =
    input.rawBrand && input.validBrandSlugs.has(input.rawBrand)
      ? input.rawBrand
      : undefined;

  return { valid: true, page, sort, categorySlug, brandSlug };
}

/**
 * Pure promo price evaluation using injectable `now` (F2-07 AC-5).
 */
export function resolveEffectivePrice(input: {
  priceCents: number;
  promoPriceCents: number | null;
  promoStartsAt: Date | null;
  promoEndsAt: Date | null;
  now: Date;
}): { effectivePriceCents: number; hasActivePromo: boolean } {
  if (
    input.promoPriceCents === null ||
    input.promoPriceCents >= input.priceCents
  ) {
    return { effectivePriceCents: input.priceCents, hasActivePromo: false };
  }

  const nowMs = input.now.getTime();
  if (input.promoStartsAt && nowMs < input.promoStartsAt.getTime()) {
    return { effectivePriceCents: input.priceCents, hasActivePromo: false };
  }
  if (input.promoEndsAt && nowMs > input.promoEndsAt.getTime()) {
    return { effectivePriceCents: input.priceCents, hasActivePromo: false };
  }

  return {
    effectivePriceCents: input.promoPriceCents,
    hasActivePromo: true,
  };
}

/**
 * Strips ASCII control characters and trims a public search query.
 */
export function sanitizeSearchQuery(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
}
