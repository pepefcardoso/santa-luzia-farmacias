import "server-only";
import { count, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { parseRequiredEnv } from "@/lib/env";
import type { StaffActor } from "@/modules/identity/dto";
import {
  MAX_PUSH_SUBSCRIPTIONS_PER_STAFF,
  type StaffPushStatusDto,
} from "./dto";
import { mailEnvSchema, parseVapidEnv } from "./env";
import { pushSubscription } from "./schema";

/**
 * Checks whether SMTP mail delivery is configured via environment variables
 * without attempting to connect or send any e-mail (F2-08 readiness item 6).
 */
export function isMailConfigured(
  source?: Record<string, string | undefined>,
): boolean {
  try {
    const parsed = parseRequiredEnv(mailEnvSchema, source);
    return (
      parsed.MAIL_TRANSPORT === "smtp" &&
      Boolean(parsed.SMTP_HOST && parsed.SMTP_HOST.trim().length > 0) &&
      Boolean(parsed.MAIL_FROM && parsed.MAIL_FROM.trim().length > 0)
    );
  } catch {
    return false;
  }
}

/**
 * Returns true when all three VAPID environment variables are present and valid (F3a-08 AC-4).
 */
export function isPushConfigured(
  source?: Record<string, string | undefined>,
): boolean {
  return parseVapidEnv(source) !== null;
}

/**
 * Returns the VAPID public key when Web Push is configured, or `null` otherwise.
 * Never exposes `VAPID_PRIVATE_KEY`.
 */
export function getVapidPublicKey(
  source?: Record<string, string | undefined>,
): string | null {
  return parseVapidEnv(source)?.publicKey ?? null;
}

/**
 * Returns Web Push configuration status and active subscription count for the authenticated staff member.
 * Never returns endpoints or cryptographic keys.
 */
export async function getStaffPushStatus(
  actor: StaffActor,
  deps?: {
    db?: DbExecutor;
    env?: Record<string, string | undefined>;
  },
): Promise<StaffPushStatusDto> {
  const vapid = parseVapidEnv(deps?.env);
  if (!vapid) {
    return {
      configured: false,
      vapidPublicKey: null,
      activeSubscriptionsCount: 0,
      maxSubscriptions: MAX_PUSH_SUBSCRIPTIONS_PER_STAFF,
    };
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({ total: count() })
    .from(pushSubscription)
    .where(eq(pushSubscription.staffId, actor.id));

  return {
    configured: true,
    vapidPublicKey: vapid.publicKey,
    activeSubscriptionsCount: Number(row?.total ?? 0),
    maxSubscriptions: MAX_PUSH_SUBSCRIPTIONS_PER_STAFF,
  };
}
