import { describe, expect, it } from "vitest";
import {
  createProductInputSchema,
  updateProductInputSchema,
  updateProductPriceInputSchema,
} from "./dto";
import {
  evaluatePublishRules,
  isValidGtin,
  slugify,
  validatePromoPricing,
} from "./rules";

describe("F2-02: catalog pure domain rules", () => {
  it("F2-02 AC-8: slugify removes accents, lowercases, and collapses separators", () => {
    expect(slugify("Água micelar Café")).toBe("agua-micelar-cafe");
    expect(slugify("  Shampoo 400 ml — Extra Suave!  ")).toBe(
      "shampoo-400-ml-extra-suave",
    );
    expect(slugify("Coração & Ação")).toBe("coracao-acao");
  });

  it("F2-02 AC-4: validates GTIN-8, 12, 13, 14 check digits and preserves leading zeros", () => {
    // Valid GTINs (including leading zero)
    expect(isValidGtin("96385074")).toBe(true); // GTIN-8
    expect(isValidGtin("012345678905")).toBe(true); // GTIN-12 with leading zero
    expect(isValidGtin("7891000100103")).toBe(true); // GTIN-13
    expect(isValidGtin("00012345600012")).toBe(true); // GTIN-14 with leading zeros

    // Invalid check digits / lengths / non-digits
    expect(isValidGtin("7891000100104")).toBe(false);
    expect(isValidGtin("1234567")).toBe(false);
    expect(isValidGtin("789100010010a")).toBe(false);

    // Schema preserves leading zeros as string
    const parsed = createProductInputSchema.safeParse({
      name: "Shampoo Neutro",
      categoryId: "00000000-0000-4000-8000-000000000001",
      ean: "012345678905",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.ean).toBe("012345678905");
    }
  });

  it("F2-02 AC-6: rejects promo >= price, inverted promo dates, and decimal priceCents", () => {
    expect(
      validatePromoPricing({
        priceCents: 2990,
        promoPriceCents: 2990,
        promoStartsAt: null,
        promoEndsAt: null,
      }).valid,
    ).toBe(false);

    expect(
      validatePromoPricing({
        priceCents: 2990,
        promoPriceCents: 3500,
        promoStartsAt: null,
        promoEndsAt: null,
      }).valid,
    ).toBe(false);

    expect(
      validatePromoPricing({
        priceCents: 2990,
        promoPriceCents: 2490,
        promoStartsAt: new Date("2026-12-10T00:00:00Z"),
        promoEndsAt: new Date("2026-12-05T00:00:00Z"),
      }).valid,
    ).toBe(false);

    expect(
      validatePromoPricing({
        priceCents: 2990,
        promoPriceCents: 2490,
        promoStartsAt: new Date("2026-12-05T00:00:00Z"),
        promoEndsAt: new Date("2026-12-10T00:00:00Z"),
      }).valid,
    ).toBe(true);

    const decimalPrice = updateProductPriceInputSchema.safeParse({
      productId: "00000000-0000-4000-8000-000000000001",
      priceCents: 29.9,
    });
    expect(decimalPrice.success).toBe(false);
  });

  it("F2-02 AC-10: strict product.edit schemas reject priceCents, promo fields, and status", () => {
    const withPrice = updateProductInputSchema.safeParse({
      productId: "00000000-0000-4000-8000-000000000001",
      name: "Creme Hidratante 200 g",
      description: "Descrição longa o suficiente para passar na validação.",
      categoryId: "00000000-0000-4000-8000-000000000002",
      priceCents: 1990,
    });
    expect(withPrice.success).toBe(false);

    const withStatus = createProductInputSchema.safeParse({
      name: "Creme Hidratante 200 g",
      categoryId: "00000000-0000-4000-8000-000000000002",
      status: "published",
    });
    expect(withStatus.success).toBe(false);
  });

  it("F2-02 AC-1 & AC-12 & F2-03 AC-7: evaluatePublishRules blocks non-sellable category, archived status, and zero images", () => {
    const nonSellable = evaluatePublishRules({
      name: "Creme Hidratante 200 g",
      description: "Hidratação profunda para pele seca, uso diário dermatológico.",
      priceCents: 2990,
      status: "draft",
      imageCount: 1,
      category: { sellable: false, published: true, requiresReview: false },
    });
    expect(nonSellable.eligible).toBe(false);

    const archived = evaluatePublishRules({
      name: "Creme Hidratante 200 g",
      description: "Hidratação profunda para pele seca, uso diário dermatológico.",
      priceCents: 2990,
      status: "archived",
      imageCount: 1,
      category: { sellable: true, published: true, requiresReview: false },
    });
    expect(archived.eligible).toBe(false);

    const noImage = evaluatePublishRules({
      name: "Creme Hidratante 200 g",
      description: "Hidratação profunda para pele seca, uso diário dermatológico.",
      priceCents: 2990,
      status: "draft",
      imageCount: 0,
      category: { sellable: true, published: true, requiresReview: false },
    });
    expect(noImage.eligible).toBe(false);
    if (!noImage.eligible) {
      expect(noImage.reasons.some((r) => /imagem/i.test(r))).toBe(true);
    }
  });
});
