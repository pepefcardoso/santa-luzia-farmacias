import "server-only";
import QRCode from "qrcode";

const MAX_QR_PAYLOAD_LENGTH = 2048;

export interface QrSvgOptions {
  width?: number;
  margin?: number;
  errorCorrectionLevel?: "L" | "M" | "Q" | "H";
  darkColor?: string;
  lightColor?: string;
}

/**
 * Generates a self-contained SVG data URI (`data:image/svg+xml;base64,...`) locally
 * without external HTTP requests or `dangerouslySetInnerHTML` (FIX-5).
 */
export async function generateQrSvgDataUrl(
  payload: string,
  options?: QrSvgOptions,
): Promise<string> {
  const trimmed = payload.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QR_PAYLOAD_LENGTH) {
    throw new Error("Conteúdo inválido para geração de QR Code.");
  }

  const svg = await QRCode.toString(trimmed, {
    type: "svg",
    errorCorrectionLevel: options?.errorCorrectionLevel ?? "M",
    margin: options?.margin ?? 2,
    width: options?.width ?? 180,
    color: {
      dark: options?.darkColor ?? "#1a2e1e",
      light: options?.lightColor ?? "#ffffff",
    },
  });

  const base64 = Buffer.from(svg, "utf8").toString("base64");
  return `data:image/svg+xml;base64,${base64}`;
}
