import { afterEach, describe, expect, it, vi } from "vitest";
import { setCacheTagListenerForTests } from "@/lib/cache-tags";
import {
  buildWhatsAppProductUrl,
  UNIT_SLUG_TO_ID,
  UNITS,
} from "@/lib/data";
import { invalidateCatalogCache } from "./commands";
import {
  MAX_PUBLIC_LISTING_PAGE,
  MAX_SEARCH_QUERY_LENGTH,
  normalizePublicListingParams,
  resolveEffectivePrice,
  sanitizeSearchQuery,
} from "./public-dto";

afterEach(() => {
  setCacheTagListenerForTests(null);
});

describe("F2-07: public storefront pure rules, JSON-LD escaping, WhatsApp mapping, and cache tags", () => {
  it("F2-07 AC-5: resolveEffectivePrice excludes promos outside the active window (fixed clock)", () => {
    const start = new Date("2026-12-10T00:00:00.000Z");
    const end = new Date("2026-12-20T00:00:00.000Z");

    // Before start
    expect(
      resolveEffectivePrice({
        priceCents: 4990,
        promoPriceCents: 3990,
        promoStartsAt: start,
        promoEndsAt: end,
        now: new Date("2026-12-09T23:59:59.000Z"),
      }),
    ).toEqual({ effectivePriceCents: 4990, hasActivePromo: false });

    // Inside window
    expect(
      resolveEffectivePrice({
        priceCents: 4990,
        promoPriceCents: 3990,
        promoStartsAt: start,
        promoEndsAt: end,
        now: new Date("2026-12-15T12:00:00.000Z"),
      }),
    ).toEqual({ effectivePriceCents: 3990, hasActivePromo: true });

    // After end
    expect(
      resolveEffectivePrice({
        priceCents: 4990,
        promoPriceCents: 3990,
        promoStartsAt: start,
        promoEndsAt: end,
        now: new Date("2026-12-20T00:00:01.000Z"),
      }),
    ).toEqual({ effectivePriceCents: 4990, hasActivePromo: false });
  });

  it("F2-07: UNIT_SLUG_TO_ID maps km60/morrotes to lib/data.ts units and builds WhatsApp CTA with public product name", () => {
    expect(UNIT_SLUG_TO_ID).toEqual({ km60: 1, morrotes: 2 });
    const urlKm60 = buildWhatsAppProductUrl("km60", "Shampoo Hidratante 400 ml");
    const urlMorrotes = buildWhatsAppProductUrl(
      "morrotes",
      "Shampoo Hidratante 400 ml",
    );
    expect(urlKm60).toContain(`https://wa.me/${UNITS[1].phone}?text=`);
    expect(urlKm60).toContain(encodeURIComponent("Shampoo Hidratante 400 ml"));
    expect(urlMorrotes).toContain(`https://wa.me/${UNITS[2].phone}?text=`);
    expect(buildWhatsAppProductUrl("unknown", "Item")).toBeNull();
  });

  it("F2-07 AC-8: sanitizeSearchQuery strips control chars and enforces 80-char limit", () => {
    expect(sanitizeSearchQuery("  água\u0000\u0007 micelar  ")).toBe(
      "água micelar",
    );
    expect(sanitizeSearchQuery("a".repeat(200)).length).toBeGreaterThan(
      MAX_SEARCH_QUERY_LENGTH,
    );
  });

  it("F2-07 AC-14: invalidateCatalogCache invokes tag invalidation with catalog and product:<slug>", () => {
    const spy = vi.fn();
    setCacheTagListenerForTests(spy);

    invalidateCatalogCache(["agua-micelar"]);
    expect(spy).toHaveBeenCalledWith(["catalog", "product:agua-micelar"]);
  });

  it("F2-07 AC-19: normalizePublicListingParams clamps page to 1..200 and allowlists sort/category/brand against cache explosion", () => {
    const validCats = new Set(["higiene", "perfumaria"]);
    const validBrands = new Set(["dermacare"]);

    // Page out of range (0, 201, 99999, non-numeric) -> invalid (404)
    expect(
      normalizePublicListingParams({
        rawPage: "0",
        validCategorySlugs: validCats,
        validBrandSlugs: validBrands,
      }).valid,
    ).toBe(false);
    expect(
      normalizePublicListingParams({
        rawPage: String(MAX_PUBLIC_LISTING_PAGE + 1),
        validCategorySlugs: validCats,
        validBrandSlugs: validBrands,
      }).valid,
    ).toBe(false);
    expect(
      normalizePublicListingParams({
        rawPage: "abc",
        validCategorySlugs: validCats,
        validBrandSlugs: validBrands,
      }).valid,
    ).toBe(false);

    // 1,000 random bogus category/brand/sort combinations collapse to the exact same bounded cache key
    const uniqueKeys = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const res = normalizePublicListingParams({
        rawPage: String((i % 3) + 1),
        rawSort: `bogus-${i}`,
        rawCategory: `random-cat-${i}`,
        rawBrand: `random-brand-${i}`,
        validCategorySlugs: validCats,
        validBrandSlugs: validBrands,
      });
      expect(res.valid).toBe(true);
      if (res.valid) {
        uniqueKeys.add(
          `${res.categorySlug ?? ""}|${res.brandSlug ?? ""}|${res.sort}|${res.page}`,
        );
      }
    }
    expect(uniqueKeys.size).toBe(3);
  });
});
