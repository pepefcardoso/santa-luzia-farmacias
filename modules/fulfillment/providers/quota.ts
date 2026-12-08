import "server-only";
import type { DbExecutor } from "@/lib/db/types";
import { consume, peekRateLimit } from "@/lib/rate-limit";
import type { Clock } from "@/lib/time";

/**
 * OpenRouteService Free Plan documented daily quotas:
 * - Geocode (`/geocode/search/structured`): 1,000 requests / day
 * - Directions (`/v2/directions/driving-car`): 2,000 requests / day
 *
 * Circuit opens proactively at 90% of daily quota (`900` / `1,800`), or immediately
 * upon receiving HTTP 403/429 quota-exhaustion from ORS, and resets at the next
 * UTC day boundary (`windowSeconds = 86_400`, backed by PostgreSQL `rate_limit`).
 */
export const ORS_GEOCODE_DAILY_QUOTA = 1_000;
export const ORS_GEOCODE_CIRCUIT_THRESHOLD = 900;
export const ORS_DIRECTIONS_DAILY_QUOTA = 2_000;
export const ORS_DIRECTIONS_CIRCUIT_THRESHOLD = 1_800;

export const PROVIDER_QUOTA_WINDOW_SECONDS = 86_400; // 1 UTC day

export type DistanceProviderEndpoint = "geocode" | "directions";

export interface ProviderQuotaConfig {
  readonly geocodeThreshold?: number;
  readonly directionsThreshold?: number;
}

export interface ProviderQuotaDeps {
  readonly db?: DbExecutor;
  readonly clock?: Clock;
  readonly quotaConfig?: ProviderQuotaConfig;
}

function usageKey(provider: string, endpoint: DistanceProviderEndpoint): string {
  return `fulfillment_quota:${provider}:${endpoint}`;
}

function trippedKey(provider: string, endpoint: DistanceProviderEndpoint): string {
  return `fulfillment_circuit_open:${provider}:${endpoint}`;
}

function thresholdFor(
  endpoint: DistanceProviderEndpoint,
  config?: ProviderQuotaConfig,
): number {
  if (endpoint === "geocode") {
    return config?.geocodeThreshold ?? ORS_GEOCODE_CIRCUIT_THRESHOLD;
  }
  return config?.directionsThreshold ?? ORS_DIRECTIONS_CIRCUIT_THRESHOLD;
}

/**
 * Returns `true` if the daily circuit breaker is currently open for `provider`/`endpoint`
 * (either local counter reached the threshold or provider returned quota exhaustion today).
 */
export async function isProviderCircuitOpen(
  provider: string,
  endpoint: DistanceProviderEndpoint,
  deps?: ProviderQuotaDeps,
): Promise<boolean> {
  const tripped = await peekRateLimit(
    trippedKey(provider, endpoint),
    { limit: 1, windowSeconds: PROVIDER_QUOTA_WINDOW_SECONDS },
    { db: deps?.db, clock: deps?.clock },
  );
  if (!tripped.allowed) {
    return true;
  }

  const limit = thresholdFor(endpoint, deps?.quotaConfig);
  const usage = await peekRateLimit(
    usageKey(provider, endpoint),
    { limit, windowSeconds: PROVIDER_QUOTA_WINDOW_SECONDS },
    { db: deps?.db, clock: deps?.clock },
  );
  return !usage.allowed;
}

/**
 * Atomically reserves 1 daily quota unit before calling the external provider.
 * Returns `{ allowed: false }` if the circuit is already open or threshold is exceeded.
 */
export async function tryConsumeProviderQuota(
  provider: string,
  endpoint: DistanceProviderEndpoint,
  deps?: ProviderQuotaDeps,
): Promise<{ allowed: boolean; count: number; limit: number }> {
  const limit = thresholdFor(endpoint, deps?.quotaConfig);

  const tripped = await peekRateLimit(
    trippedKey(provider, endpoint),
    { limit: 1, windowSeconds: PROVIDER_QUOTA_WINDOW_SECONDS },
    { db: deps?.db, clock: deps?.clock },
  );
  if (!tripped.allowed) {
    return { allowed: false, count: limit, limit };
  }

  const result = await consume(
    usageKey(provider, endpoint),
    { limit, windowSeconds: PROVIDER_QUOTA_WINDOW_SECONDS },
    { db: deps?.db, clock: deps?.clock },
  );
  return {
    allowed: result.allowed,
    count: result.count,
    limit,
  };
}

/**
 * Trips the circuit breaker for the remainder of the current UTC day
 * (e.g., when ORS returns 403/429 quota exceeded before our local threshold).
 */
export async function tripProviderCircuit(
  provider: string,
  endpoint: DistanceProviderEndpoint,
  deps?: ProviderQuotaDeps,
): Promise<void> {
  await consume(
    trippedKey(provider, endpoint),
    { limit: 1, windowSeconds: PROVIDER_QUOTA_WINDOW_SECONDS },
    { db: deps?.db, clock: deps?.clock },
  );
}
