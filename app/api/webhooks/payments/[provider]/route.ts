import { NextResponse, type NextRequest } from "next/server";
import { isErr } from "@/lib/result";
import { handleProviderEvent } from "@/modules/payments/commands";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BODY_BYTES = 256 * 1024; // 256 KiB

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

/**
 * Generic payment provider webhook endpoint (F3b-01, ADR-004).
 * Thin handler: reads raw text body BEFORE any parsing, enforces size cap,
 * delegates signature verification + minimal inbox persistence to `handleProviderEvent`.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_WEBHOOK_BODY_BYTES) {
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

  const { provider } = await context.params;
  const result = await handleProviderEvent(provider, rawBody, request.headers);

  if (isErr(result)) {
    const status =
      result.error.httpStatus ??
      (result.error.code === "InvalidSignature" ? 401 : 400);
    return NextResponse.json(
      { ok: false, error: result.error.code },
      { status, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    { ok: true, duplicate: result.value.duplicate },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
