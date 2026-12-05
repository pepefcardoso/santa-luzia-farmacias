import "server-only";
import QRCode from "qrcode";

const MAX_EMV_LENGTH = 1024;

/**
 * Generates a self-contained SVG data URI for a Pix EMV payload 100% locally (F3b-02 AC-8).
 * Never makes external requests, never logs the EMV string, and requires no `dangerouslySetInnerHTML`.
 */
export async function generatePixQrDataUrl(emv: string): Promise<string> {
  const trimmed = emv.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_EMV_LENGTH) {
    throw new Error("Código Pix inválido para geração de QR Code.");
  }

  const svg = await QRCode.toString(trimmed, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 2,
    width: 256,
    color: {
      dark: "#1a2e1e",
      light: "#ffffff",
    },
  });

  const base64 = Buffer.from(svg, "utf8").toString("base64");
  return `data:image/svg+xml;base64,${base64}`;
}
