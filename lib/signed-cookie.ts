import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { parseRequiredEnv } from "./env";

const MIN_SECRET_LENGTH = 32;
export const MAX_ORDER_ACCESS_COOKIE_ENTRIES = 5;
export const MAX_ORDER_ACCESS_COOKIE_BYTES = 3 * 1024; // 3 KB (F3a-02)

const orderAccessSecretEnvSchema = z.object({
  ORDER_ACCESS_COOKIE_SECRET: z
    .string()
    .min(
      MIN_SECRET_LENGTH,
      "ORDER_ACCESS_COOKIE_SECRET must be at least 32 characters",
    ),
});

/**
 * Lazily reads and validates `ORDER_ACCESS_COOKIE_SECRET` (never at boot/import).
 */
export function getOrderAccessCookieSecret(
  source?: Record<string, string | undefined>,
): string {
  const parsed = parseRequiredEnv(orderAccessSecretEnvSchema, source);
  return parsed.ORDER_ACCESS_COOKIE_SECRET;
}

function computeSignature(payloadB64: string, secret: string): string {
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Signs an arbitrary JSON-serializable payload with HMAC-SHA256 in base64url format:
 * `<base64url(json)>.<base64url(hmac)>`.
 */
export function signCookiePayload(payload: unknown, secret: string): string {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error("Cookie signing secret must be at least 32 characters.");
  }
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = computeSignature(encoded, secret);
  return `${encoded}.${sig}`;
}

/**
 * Verifies a signed cookie string in constant time and parses its JSON payload.
 * Returns `null` on any malformation, tampering, or signature mismatch.
 */
export function verifyCookiePayload(
  rawCookie: string | null | undefined,
  secret: string,
): unknown | null {
  if (!rawCookie || secret.length < MIN_SECRET_LENGTH) {
    return null;
  }
  const dotIdx = rawCookie.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== rawCookie.lastIndexOf(".")) {
    return null;
  }

  const encoded = rawCookie.slice(0, dotIdx);
  const providedSig = rawCookie.slice(dotIdx + 1);
  if (encoded.length === 0 || providedSig.length === 0) {
    return null;
  }

  const expectedSig = computeSignature(encoded, secret);
  if (!safeEqual(providedSig, expectedSig)) {
    return null;
  }

  try {
    const json = Buffer.from(encoded, "base64url").toString("utf8");
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

export type OrderAccessCookieScopeCode = "v" | "pv";

export interface OrderAccessCookieEntry {
  /** Order `public_id` */
  p: string;
  /** Compact scope: `'v'` = view, `'pv'` = pay + view */
  s: OrderAccessCookieScopeCode;
  /** Expiry unix timestamp in seconds */
  e: number;
}

const orderAccessEntrySchema = z.object({
  p: z.string().regex(/^[A-Za-z0-9_-]{16,40}$/),
  s: z.enum(["v", "pv"]),
  e: z.number().int().positive(),
});

const orderAccessListSchema = z
  .array(orderAccessEntrySchema)
  .max(MAX_ORDER_ACCESS_COOKIE_ENTRIES);

/**
 * Reads and verifies the `sl_oa` cookie list, automatically filtering out expired entries.
 */
export function readOrderAccessCookie(
  rawCookie: string | null | undefined,
  secret: string,
  now: Date = new Date(),
): OrderAccessCookieEntry[] {
  const payload = verifyCookiePayload(rawCookie, secret);
  if (!payload) return [];

  const parsed = orderAccessListSchema.safeParse(payload);
  if (!parsed.success) return [];

  const nowUnix = Math.floor(now.getTime() / 1_000);
  return parsed.data.filter((entry) => entry.e > nowUnix);
}

/**
 * Upserts a newly redeemed order access entry at the front of the `sl_oa` cookie list,
 * prunes expired entries, caps at 5 entries (dropping oldest), and ensures ≤ 3 KB (F3a-02 AC-3).
 */
export function upsertOrderAccessCookie(
  existingRaw: string | null | undefined,
  nextEntry: OrderAccessCookieEntry,
  secret: string,
  now: Date = new Date(),
): string {
  const current = readOrderAccessCookie(existingRaw, secret, now);
  const deduped = current.filter((item) => item.p !== nextEntry.p);
  const nextList = [nextEntry, ...deduped].slice(
    0,
    MAX_ORDER_ACCESS_COOKIE_ENTRIES,
  );

  let signed = signCookiePayload(nextList, secret);
  while (
    Buffer.byteLength(signed, "utf8") > MAX_ORDER_ACCESS_COOKIE_BYTES &&
    nextList.length > 1
  ) {
    nextList.pop();
    signed = signCookiePayload(nextList, secret);
  }
  return signed;
}
