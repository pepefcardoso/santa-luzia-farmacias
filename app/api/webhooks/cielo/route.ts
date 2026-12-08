import { NextResponse, type NextRequest } from "next/server";
import { getClientIpFromHeaders, rateLimitIpKey } from "@/lib/client-ip";
import { consume } from "@/lib/rate-limit";
import { isErr } from "@/lib/result";
import { handleProviderEvent } from "@/modules/payments/commands";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BODY_BYTES = 256 * 1024; // 256 KiB
const CIELO_WEBHOOK_RATE_LIMIT = {
  limit: 60,
  windowSeconds: 60,
} as const;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

/**
 * Cielo "Post de Notificação" endpoint (F3b-04, ADR-004).
 *
 * Thin handler:
 * 1. Enforces per-IP rate limit (429, AC-6) via PostgreSQL `rate_limit`.
 * 2. Enforces body size cap (413) and reads raw body BEFORE any JSON parsing.
 * 3. Delegates format validation, unknown PaymentId silent ignore (200, AC-2),
 *    and minimal inbox persistence + `getPayment` job enqueue to `handleProviderEvent`.
 *
 * Security model: Cielo notifications are unauthenticated hints; authoritative status
 * ALWAYS comes from `getPayment(PaymentId)` in the background job (AC-3).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const clientIp = rateLimitIpKey(getClientIpFromHeaders(request.headers));
  const rl = await consume(
    `webhook:cielo:ip:${clientIp}`,
    CIELO_WEBHOOK_RATE_LIMIT,
  );
  if (!rl.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((rl.resetAt.getTime() - Date.now()) / 1_000),
    );
    return NextResponse.json(
      { ok: false, error: "TooManyRequests" },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(retryAfterSeconds),
        },
      },
    );
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (
      Number.isFinite(declaredBytes) &&
      declaredBytes > MAX_WEBHOOK_BODY_BYTES
    ) {
      return NextResponse.json(
        { ok: false, error: "PayloadTooLarge" },
        { status: 413, headers: NO_STORE_HEADERS },
      );
    }
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json(
      { ok: false, error: "InvalidPayload" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, error: "PayloadTooLarge" },
      { status: 413, headers: NO_STORE_HEADERS },
    );
  }

  const result = await handleProviderEvent(
    "cielo",
    rawBody,
    request.headers,
  );

  if (isErr(result)) {
    // Cielo notifications have no signature; verifyWebhook failures are malformed payloads -> 400.
    const status =
      result.error.code === "InvalidSignature"
        ? 400
        : (result.error.httpStatus ?? 400);
    return NextResponse.json(
      {
        ok: false,
        error:
          result.error.code === "InvalidSignature"
            ? "InvalidPayload"
            : result.error.code,
      },
      { status, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    { ok: true, duplicate: result.value.duplicate },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
