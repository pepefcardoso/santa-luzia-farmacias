import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import {
  ACCESS_TOKEN_REGEX,
  type OrderAccessScope,
  type OrderStatus,
} from "./dto";
import { order, orderAccessToken } from "./schema";

export const VIEW_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1_000; // 30 days
export const MAX_ACTIVE_TOKENS_PER_ORDER = 20;
const LAST_USED_THROTTLE_MS = 60_000; // max 1 update / min

export function hashAccessToken(rawToken: string): Buffer {
  return createHash("sha256").update(rawToken, "utf8").digest();
}

export interface MintAccessTokenInput {
  scopes: readonly OrderAccessScope[];
  ttlMs: number;
  label: string;
  clock?: Clock;
}

export interface MintAccessTokenResult {
  tokenId: string;
  /** Cleartext 43-char base64url token — returned ONLY here, NEVER persisted or logged. */
  rawToken: string;
  expiresAt: Date;
}

/**
 * Mints a new order access token (32 random bytes base64url = 43 chars).
 * Stores ONLY its SHA-256 hash in `order_access_token` (ADR-010, F3a-02 AC-1, AC-6).
 *
 * - For `email:*` labels, revokes prior UNUSED (`last_used_at IS NULL`) tokens of the
 *   same `label` and overlapping scope to avoid accumulation across retries/resends.
 * - Caps active tokens per order at 20.
 */
export async function mintAccessToken(
  exec: DbExecutor,
  orderId: string,
  input: MintAccessTokenInput,
): Promise<MintAccessTokenResult> {
  const now = (input.clock ?? systemClock).now();
  const uniqueScopes = Array.from(new Set(input.scopes));
  if (uniqueScopes.length === 0) {
    throw new Error("At least one scope is required to mint an access token.");
  }

  // Revoke prior unused tokens of same `email:*` label + overlapping scopes (AC-6)
  if (input.label.startsWith("email:")) {
    await exec
      .update(orderAccessToken)
      .set({ revokedAt: now })
      .where(
        and(
          eq(orderAccessToken.orderId, orderId),
          eq(orderAccessToken.label, input.label),
          isNull(orderAccessToken.revokedAt),
          isNull(orderAccessToken.lastUsedAt),
          sql`${orderAccessToken.scopes} && ARRAY[${sql.join(
            uniqueScopes.map((s) => sql`${s}`),
            sql`, `,
          )}]::text[]`,
        ),
      );
  }

  // Enforce max 20 active tokens per order (revoke oldest excess if needed)
  const activeTokens = await exec
    .select({ id: orderAccessToken.id })
    .from(orderAccessToken)
    .where(
      and(
        eq(orderAccessToken.orderId, orderId),
        isNull(orderAccessToken.revokedAt),
        gt(orderAccessToken.expiresAt, now),
      ),
    )
    .orderBy(asc(orderAccessToken.createdAt));

  if (activeTokens.length >= MAX_ACTIVE_TOKENS_PER_ORDER) {
    const excessCount = activeTokens.length - MAX_ACTIVE_TOKENS_PER_ORDER + 1;
    const toRevoke = activeTokens.slice(0, excessCount).map((t) => t.id);
    for (const id of toRevoke) {
      await exec
        .update(orderAccessToken)
        .set({ revokedAt: now })
        .where(eq(orderAccessToken.id, id));
    }
  }

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashAccessToken(rawToken);
  const expiresAt = new Date(now.getTime() + input.ttlMs);

  const [inserted] = await exec
    .insert(orderAccessToken)
    .values({
      orderId,
      tokenHash,
      scopes: uniqueScopes,
      label: input.label,
      expiresAt,
      createdAt: now,
    })
    .returning({ id: orderAccessToken.id });

  return {
    tokenId: inserted!.id,
    rawToken,
    expiresAt,
  };
}

export interface RedeemedTokenResult {
  orderId: string;
  publicId: string;
  status: OrderStatus;
  orderExpiresAt: Date | null;
  scopes: OrderAccessScope[];
}

const GENERIC_TOKEN_ERROR = Object.freeze({
  code: "InvalidToken" as const,
  message: "Link indisponível.",
});

/**
 * Redeems a cleartext 43-char base64url access token (F3a-02 AC-2).
 * Returns a single generic error for ANY failure (malformed, unknown, expired, revoked).
 */
export async function redeemAccessToken(
  rawToken: string,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<RedeemedTokenResult, typeof GENERIC_TOKEN_ERROR>> {
  // Format validation BEFORE hitting the database (AC-2)
  if (!ACCESS_TOKEN_REGEX.test(rawToken)) {
    return err(GENERIC_TOKEN_ERROR);
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const tokenHash = hashAccessToken(rawToken);

  const [row] = await db
    .select({
      tokenId: orderAccessToken.id,
      orderId: orderAccessToken.orderId,
      scopes: orderAccessToken.scopes,
      expiresAt: orderAccessToken.expiresAt,
      revokedAt: orderAccessToken.revokedAt,
      lastUsedAt: orderAccessToken.lastUsedAt,
      publicId: order.publicId,
      status: order.status,
      orderExpiresAt: order.expiresAt,
    })
    .from(orderAccessToken)
    .innerJoin(order, eq(order.id, orderAccessToken.orderId))
    .where(eq(orderAccessToken.tokenHash, tokenHash))
    .limit(1);

  if (!row || row.revokedAt !== null || row.expiresAt <= now) {
    return err(GENERIC_TOKEN_ERROR);
  }

  // Update `last_used_at` at most once per minute
  const shouldTouch =
    row.lastUsedAt === null ||
    now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS;
  if (shouldTouch) {
    await db
      .update(orderAccessToken)
      .set({ lastUsedAt: now })
      .where(eq(orderAccessToken.id, row.tokenId));
  }

  const validScopes = row.scopes.filter(
    (s): s is OrderAccessScope => s === "view" || s === "pay",
  );

  return ok({
    orderId: row.orderId,
    publicId: row.publicId,
    status: row.status,
    orderExpiresAt: row.orderExpiresAt,
    scopes: validScopes,
  });
}

/**
 * Revokes all active access tokens for an order (optionally restricted to one scope).
 * Called on cancel, reject, expire, and LGPD anonymization (F3a-02 AC-9).
 */
export async function revokeAccessTokens(
  exec: DbExecutor,
  orderId: string,
  scope?: OrderAccessScope,
  now: Date = systemClock.now(),
): Promise<{ revokedCount: number }> {
  const conditions = [
    eq(orderAccessToken.orderId, orderId),
    isNull(orderAccessToken.revokedAt),
  ];

  if (scope) {
    conditions.push(sql`${scope} = ANY(${orderAccessToken.scopes})`);
  }

  const rows = await exec
    .update(orderAccessToken)
    .set({ revokedAt: now })
    .where(and(...conditions))
    .returning({ id: orderAccessToken.id });

  return { revokedCount: rows.length };
}
