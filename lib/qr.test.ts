import { describe, expect, it } from "vitest";
import { UNITS } from "./data";
import { generateQrSvgDataUrl } from "./qr";

describe("FIX-5: local SVG QR code generator", () => {
  it("FIX-5: generates deterministic SVG data URLs for each unit review URL without external hosts", async () => {
    const outputs = new Set<string>();

    for (const unit of Object.values(UNITS)) {
      const first = await generateQrSvgDataUrl(unit.reviewUrl, {
        width: 180,
        margin: 2,
      });
      const second = await generateQrSvgDataUrl(unit.reviewUrl, {
        width: 180,
        margin: 2,
      });

      expect(first).toBe(second);
      expect(first.startsWith("data:image/svg+xml;base64,")).toBe(true);
      expect(first).not.toContain("qrserver");

      const decodedSvg = Buffer.from(
        first.slice("data:image/svg+xml;base64,".length),
        "base64",
      ).toString("utf8");
      expect(decodedSvg).toContain("<svg");
      expect(decodedSvg).toContain("</svg>");
      expect(decodedSvg).toContain("<path");

      outputs.add(first);
    }

    const distinctUrls = new Set(Object.values(UNITS).map((u) => u.reviewUrl));
    expect(outputs.size).toBe(distinctUrls.size);

    // Distinct payloads produce distinct QR matrices
    const qrA = await generateQrSvgDataUrl("https://example.test/unit-a");
    const qrB = await generateQrSvgDataUrl("https://example.test/unit-b");
    expect(qrA).not.toBe(qrB);
  });

  it("FIX-5: rejects empty or oversized payloads", async () => {
    await expect(generateQrSvgDataUrl("   ")).rejects.toThrow();
    await expect(generateQrSvgDataUrl("a".repeat(2049))).rejects.toThrow();
  });
});
