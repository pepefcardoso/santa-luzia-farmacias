import { describe, expect, it } from "vitest";
import { generatePixQrDataUrl } from "./qr";

describe("F3b-02: local Pix QR Code helper (unit)", () => {
  it("F3b-02 AC-8: generates a local self-contained SVG data URI without external URLs", async () => {
    const sampleEmv =
      "00020126580014BR.GOV.BCB.PIX0136fake_pix_000001520400005303986540549.905802BR5918SANTA LUZIA FARMAC6007TUBARAO62070503***6304FAKE";
    const dataUrl = await generatePixQrDataUrl(sampleEmv);

    expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const decodedSvg = Buffer.from(
      dataUrl.slice("data:image/svg+xml;base64,".length),
      "base64",
    ).toString("utf8");
    expect(decodedSvg).toContain("<svg");
    expect(decodedSvg).toContain("</svg>");
    expect(decodedSvg).not.toContain("<script");
    expect(decodedSvg).not.toContain("<image");
    expect(decodedSvg).not.toContain("https://");
    expect(decodedSvg.replace('xmlns="http://www.w3.org/2000/svg"', "")).not.toContain("http://");
  });

  it("rejects empty or oversized EMV payloads", async () => {
    await expect(generatePixQrDataUrl("   ")).rejects.toThrow();
    await expect(generatePixQrDataUrl("a".repeat(2000))).rejects.toThrow();
  });
});
