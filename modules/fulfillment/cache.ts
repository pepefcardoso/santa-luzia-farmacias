import "server-only";
import { and, eq, gt, lte } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { systemClock, type Clock } from "@/lib/time";
import { geocodeCache, routeCache } from "./schema";

export const GEOCODE_CACHE_TTL_DAYS = 90;
export const ROUTE_CACHE_TTL_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1_000;

export interface CachedGeocodeEntry {
  readonly lat: number;
  readonly lng: number;
  readonly provider: string;
  readonly precision: "address" | "cep";
  readonly expiresAt: Date;
}

export interface CachedRouteEntry {
  readonly distanceM: number;
  readonly durationS: number;
  readonly provider: string;
  readonly expiresAt: Date;
}

export interface CacheDeps {
  readonly db?: DbExecutor;
  readonly clock?: Clock;
}

export async function getCachedGeocode(
  keyHash: string,
  deps?: CacheDeps,
): Promise<CachedGeocodeEntry | null> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [row] = await db
    .select()
    .from(geocodeCache)
    .where(and(eq(geocodeCache.keyHash, keyHash), gt(geocodeCache.expiresAt, now)))
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    lat: Number(row.lat),
    lng: Number(row.lng),
    provider: row.provider,
    precision: row.precision === "address" ? "address" : "cep",
    expiresAt: row.expiresAt,
  };
}

export async function setCachedGeocode(
  keyHash: string,
  entry: {
    lat: number;
    lng: number;
    provider: string;
    precision: "address" | "cep";
  },
  deps?: CacheDeps,
): Promise<void> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const expiresAt = new Date(now.getTime() + GEOCODE_CACHE_TTL_DAYS * DAY_MS);

  await db
    .insert(geocodeCache)
    .values({
      keyHash,
      lat: entry.lat.toFixed(6),
      lng: entry.lng.toFixed(6),
      provider: entry.provider,
      precision: entry.precision,
      expiresAt,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: geocodeCache.keyHash,
      set: {
        lat: entry.lat.toFixed(6),
        lng: entry.lng.toFixed(6),
        provider: entry.provider,
        precision: entry.precision,
        expiresAt,
        createdAt: now,
      },
    });
}

export async function getCachedRoute(
  keyHash: string,
  deps?: CacheDeps,
): Promise<CachedRouteEntry | null> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [row] = await db
    .select()
    .from(routeCache)
    .where(and(eq(routeCache.keyHash, keyHash), gt(routeCache.expiresAt, now)))
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    distanceM: row.distanceM,
    durationS: row.durationS,
    provider: row.provider,
    expiresAt: row.expiresAt,
  };
}

export async function setCachedRoute(
  keyHash: string,
  entry: {
    distanceM: number;
    durationS: number;
    provider: string;
  },
  deps?: CacheDeps,
): Promise<void> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const expiresAt = new Date(now.getTime() + ROUTE_CACHE_TTL_DAYS * DAY_MS);

  await db
    .insert(routeCache)
    .values({
      keyHash,
      distanceM: Math.max(0, Math.round(entry.distanceM)),
      durationS: Math.max(0, Math.round(entry.durationS)),
      provider: entry.provider,
      expiresAt,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: routeCache.keyHash,
      set: {
        distanceM: Math.max(0, Math.round(entry.distanceM)),
        durationS: Math.max(0, Math.round(entry.durationS)),
        provider: entry.provider,
        expiresAt,
        createdAt: now,
      },
    });
}

/**
 * Purges expired rows from `geocode_cache` and `route_cache` (reused by F3-00 `maintenance.cleanup`).
 */
export async function purgeExpiredFulfillmentCaches(
  deps?: CacheDeps,
): Promise<{ deletedGeocodeCount: number; deletedRouteCount: number }> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [deletedGeocode, deletedRoute] = await Promise.all([
    db
      .delete(geocodeCache)
      .where(lte(geocodeCache.expiresAt, now))
      .returning({ keyHash: geocodeCache.keyHash }),
    db
      .delete(routeCache)
      .where(lte(routeCache.expiresAt, now))
      .returning({ keyHash: routeCache.keyHash }),
  ]);

  return {
    deletedGeocodeCount: deletedGeocode.length,
    deletedRouteCount: deletedRoute.length,
  };
}
