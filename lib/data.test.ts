import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { UNITS, buildWhatsAppUrl } from "./data";

describe("F0-05 AC-4: single source of truth for unit WhatsApp numbers", () => {
  it("reflects changes to UNITS phone in buildWhatsAppUrl", () => {
    const originalKm60 = UNITS[1].phone;
    const originalMorrotes = UNITS[2].phone;

    try {
      UNITS[1].phone = "5548900000001";
      UNITS[2].phone = "5548900000002";

      expect(buildWhatsAppUrl(1, "Teste")).toBe(
        "https://wa.me/5548900000001?text=Teste",
      );
      expect(buildWhatsAppUrl(2)).toBe("https://wa.me/5548900000002");
    } finally {
      UNITS[1].phone = originalKm60;
      UNITS[2].phone = originalMorrotes;
    }
  });

  it("ensures /go/km60, /go/morrotes, and layout.tsx do not hardcode unit numbers", () => {
    const rootDir = resolve(import.meta.dirname, "..");
    for (const rel of [
      "app/go/km60/page.tsx",
      "app/go/morrotes/page.tsx",
      "app/layout.tsx",
    ]) {
      const content = readFileSync(resolve(rootDir, rel), "utf8");
      expect(content).not.toContain("5548991565677");
      expect(content).not.toContain("5548974008106");
    }
  });
});
