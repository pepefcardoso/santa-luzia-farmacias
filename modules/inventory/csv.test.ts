import { describe, expect, it } from "vitest";
import { buildStockReviewCsv, sanitizeCsvCell } from "./csv";

describe("F2-05 AC-12: CSV export formula injection neutralization", () => {
  it("F2-05 AC-12: prefixes cells starting with =, +, -, @ with single quote", () => {
    expect(sanitizeCsvCell("=1+1")).toBe("'=1+1");
    expect(sanitizeCsvCell('=HYPERLINK("https://evil.test","click")')).toBe(
      `"'=HYPERLINK(""https://evil.test"",""click"")"`,
    );
    expect(sanitizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeCsvCell("-2+3")).toBe("'-2+3");
    expect(sanitizeCsvCell("@SUM(A1:A10)")).toBe("'@SUM(A1:A10)");
    expect(sanitizeCsvCell("Shampoo Neutro 400 ml")).toBe(
      "Shampoo Neutro 400 ml",
    );
  });

  it("F2-05 AC-12: buildStockReviewCsv neutralizes formula product names", () => {
    const csv = buildStockReviewCsv([
      {
        productId: "00000000-0000-4000-8000-000000000001",
        name: "=1+1",
        ean: "7891000100103",
        sku: "SKU-1",
        categoryId: "00000000-0000-4000-8000-000000000002",
        categoryName: "Higiene",
        primaryImageStorageKey: null,
        primaryImageAlt: null,
        primaryImageWidth: null,
        primaryImageHeight: null,
        onHand: 10,
        reserved: 2,
        available: 8,
        version: 1,
        countedAt: null,
        countedBy: null,
        countedByName: null,
        isStale: true,
      },
    ]);

    expect(csv).toContain("'=1+1,7891000100103,SKU-1,Higiene,10,2,8,nunca revisado,");
  });
});
