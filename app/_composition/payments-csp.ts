import "server-only";
import { EMPTY_CSP_ORIGINS, type CspExtraOrigins } from "@/lib/security-headers";
import type { PaymentProviderName } from "@/modules/payments/dto";
import { getActiveCardCspOrigins } from "@/modules/payments/queries";

/**
 * Composition-root bridge between `proxy.ts` (synchronous, no direct `modules/` import) and the
 * settings-backed active card provider CSP origins (F3c-01 AC-6).
 *
 * - `proxy()` must stay synchronous (existing contract), so it reads a process-wide snapshot.
 * - The snapshot is refreshed in the background (stale-while-revalidate, TTL below) and also
 *   warmed by `/pagar/[publicId]/page.tsx` on every render.
 * - FAIL-CLOSED: when no snapshot exists yet, or the refresh fails, the proxy receives EMPTY
 *   origins (no provider script/frame allowed). It never falls back to "allow all providers".
 * - Stored in `globalThis` so the proxy bundle and the app route bundles share one snapshot.
 */

const CSP_SNAPSHOT_TTL_MS = 30_000;
const GLOBAL_KEY = "__santaLuziaActiveCardCspSnapshot";
const GLOBAL_GEN_KEY = "__santaLuziaActiveCardCspGeneration";

interface CspSnapshot {
  origins: CspExtraOrigins;
  fetchedAtMs: number;
  refreshing: Promise<CspExtraOrigins> | null;
}

function getSnapshot(): CspSnapshot | null {
  const g = globalThis as unknown as Record<string, CspSnapshot | undefined>;
  return g[GLOBAL_KEY] ?? null;
}

function setSnapshot(value: CspSnapshot | null): void {
  const g = globalThis as unknown as Record<string, CspSnapshot | null>;
  g[GLOBAL_KEY] = value;
}

function getGeneration(): number {
  const g = globalThis as unknown as Record<string, number | undefined>;
  return g[GLOBAL_GEN_KEY] ?? 0;
}

function nextGeneration(): number {
  const g = globalThis as unknown as Record<string, number | undefined>;
  const next = (g[GLOBAL_GEN_KEY] ?? 0) + 1;
  g[GLOBAL_GEN_KEY] = next;
  return next;
}

export interface RefreshActiveCardCspOptions {
  cspOverrides?: Partial<Record<PaymentProviderName, CspExtraOrigins>>;
  env?: Record<string, string | undefined>;
  nowMs?: number;
  /** Bypass in-flight deduplication and force a fresh read (e.g. after admin settings save). */
  force?: boolean;
  /** Optional resolver override for unit tests (defaults to `getActiveCardCspOrigins`). */
  resolver?: () => Promise<CspExtraOrigins>;
}

/**
 * Re-reads `payments.card.enabled` / `payments.card.provider` via `getSetting()` and stores the
 * resulting origins. Concurrent callers share one in-flight refresh unless `force` is set.
 */
export async function refreshActiveCardCspOrigins(
  options?: RefreshActiveCardCspOptions,
): Promise<CspExtraOrigins> {
  const current = getSnapshot();
  if (
    current?.refreshing &&
    !options?.force &&
    !options?.cspOverrides &&
    !options?.env &&
    !options?.resolver
  ) {
    return current.refreshing;
  }

  const gen = nextGeneration();

  const run = (async () => {
    try {
      const origins = options?.resolver
        ? await options.resolver()
        : await getActiveCardCspOrigins({
            cspOverrides: options?.cspOverrides,
            env: options?.env,
          });
      if (getGeneration() === gen) {
        setSnapshot({
          origins,
          fetchedAtMs: options?.nowMs ?? Date.now(),
          refreshing: null,
        });
      }
      return origins;
    } catch {
      // Fail closed: drop any previous snapshot so no provider origin is allowed.
      if (getGeneration() === gen) {
        setSnapshot({
          origins: EMPTY_CSP_ORIGINS,
          fetchedAtMs: options?.nowMs ?? Date.now(),
          refreshing: null,
        });
      }
      return EMPTY_CSP_ORIGINS;
    }
  })();

  setSnapshot({
    origins: current?.origins ?? EMPTY_CSP_ORIGINS,
    fetchedAtMs: current?.fetchedAtMs ?? 0,
    refreshing: run,
  });

  return run;
}

/**
 * Boot-time warmup called from `instrumentation.ts` (`register()`, nodejs runtime).
 * Never throws and preserves fail-closed semantics (returns EMPTY origins on DB error).
 */
export async function warmActiveCardCspSnapshot(
  options?: RefreshActiveCardCspOptions,
): Promise<CspExtraOrigins> {
  try {
    return await refreshActiveCardCspOrigins(options);
  } catch {
    return EMPTY_CSP_ORIGINS;
  }
}

/**
 * Synchronous read used by `proxy.ts` on `/pagar/*` only. Triggers a background refresh when the
 * snapshot is missing or older than the TTL. Returns EMPTY origins until the first refresh lands.
 */
export function getActiveCardProviderCspOriginsSync(nowMs = Date.now()): CspExtraOrigins {
  const snapshot = getSnapshot();
  if (!snapshot || nowMs - snapshot.fetchedAtMs > CSP_SNAPSHOT_TTL_MS) {
    if (!snapshot?.refreshing) {
      void refreshActiveCardCspOrigins();
    }
  }
  return snapshot?.origins ?? EMPTY_CSP_ORIGINS;
}

/** Test helper: clears the process-wide snapshot. */
export function resetActiveCardCspSnapshotForTests(): void {
  setSnapshot(null);
}
