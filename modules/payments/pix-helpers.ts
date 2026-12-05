/**
 * Pure Pix countdown and effective-expiration helpers (F3b-02).
 * Client-safe (zero server-only imports).
 */

/**
 * Computes the effective Pix expiration: `min(pixExpiresAt, orderExpiresAt)` so a Pix
 * countdown NEVER exceeds the order payment link reservation deadline (F3b-02, ADR-007).
 */
export function computeEffectivePixExpiresAt(
  pixExpiresAt: Date,
  orderExpiresAt: Date | null,
): Date {
  if (!orderExpiresAt) {
    return new Date(pixExpiresAt.getTime());
  }
  return pixExpiresAt.getTime() <= orderExpiresAt.getTime()
    ? new Date(pixExpiresAt.getTime())
    : new Date(orderExpiresAt.getTime());
}

/**
 * Returns non-negative whole seconds remaining until `expiresAt` relative to `now`.
 */
export function computeRemainingSeconds(expiresAt: Date, now: Date): number {
  const diffMs = expiresAt.getTime() - now.getTime();
  if (diffMs <= 0) return 0;
  return Math.floor(diffMs / 1_000);
}

/**
 * Formats a remaining duration in seconds as `MM:SS` (or `H:MM:SS` when >= 1 hour).
 */
export function formatCountdown(remainingSeconds: number): string {
  const safe = Number.isFinite(remainingSeconds)
    ? Math.max(0, Math.floor(remainingSeconds))
    : 0;

  const hours = Math.floor(safe / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  const seconds = safe % 60;

  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");

  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}
