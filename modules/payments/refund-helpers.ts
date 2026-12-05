import type { PaymentStatus, RefundStatus } from "./schema";

export const DEFAULT_RECONCILE_MIN_AGE_MS = 2 * 60_000; // 2 minutes
export const STUCK_REFUND_THRESHOLD_MS = 15 * 60_000; // 15 minutes
export const MAX_RECONCILE_BACKOFF_MS = 30 * 60_000; // 30 minutes
export const BASE_RECONCILE_BACKOFF_MS = 2 * 60_000; // 2 minutes

export interface RefundBalanceItem {
  readonly amountCents: number;
  readonly status: RefundStatus;
}

/**
 * Computes the remaining refundable balance (in integer cents) for a paid payment:
 * `paidAmountCents - SUM(refund.amountCents WHERE status != 'failed')`.
 * Always returns an integer >= 0 (F3b-05 AC-3).
 */
export function computeRefundableBalanceCents(
  paidAmountCents: number,
  existingRefunds: readonly RefundBalanceItem[],
): number {
  const committed = existingRefunds.reduce((sum, r) => {
    if (r.status === "failed") return sum;
    return sum + r.amountCents;
  }, 0);
  return Math.max(0, paidAmountCents - committed);
}

/**
 * Computes the total amount already completed (`status === 'done'`) in integer cents.
 */
export function computeDoneRefundedCents(
  existingRefunds: readonly RefundBalanceItem[],
): number {
  return existingRefunds.reduce(
    (sum, r) => (r.status === "done" ? sum + r.amountCents : sum),
    0,
  );
}

/**
 * Computes the total amount currently in-flight (`status === 'requested' | 'pending'`).
 */
export function computePendingRefundedCents(
  existingRefunds: readonly RefundBalanceItem[],
): number {
  return existingRefunds.reduce(
    (sum, r) =>
      r.status === "requested" || r.status === "pending"
        ? sum + r.amountCents
        : sum,
    0,
  );
}

/**
 * Exponential backoff for payments that fail provider status queries during reconciliation.
 * 1 -> 2m, 2 -> 4m, 3 -> 8m, 4 -> 16m, 5+ -> 30m.
 */
export function computeReconcileBackoffMs(attempts: number): number {
  const safeAttempts = Math.max(1, Math.floor(attempts));
  const raw = BASE_RECONCILE_BACKOFF_MS * Math.pow(2, safeAttempts - 1);
  return Math.min(MAX_RECONCILE_BACKOFF_MS, raw);
}

export interface ReconcileCandidate {
  readonly id: string;
  readonly status: PaymentStatus;
  readonly updatedAt: Date;
  readonly reconcileNextAttemptAt: Date | null;
}

/**
 * Pure predicate deciding whether a payment should be queried by `payments.reconcile`:
 * - Status is `PENDING` or `IN_REVIEW`
 * - `updatedAt <= now - minAgeMs` (default 2 minutes)
 * - `reconcileNextAttemptAt` is null or `<= now` (respects backoff)
 */
export function isPaymentDueForReconcile(
  candidate: ReconcileCandidate,
  now: Date,
  minAgeMs: number = DEFAULT_RECONCILE_MIN_AGE_MS,
): boolean {
  if (candidate.status !== "PENDING" && candidate.status !== "IN_REVIEW") {
    return false;
  }
  if (now.getTime() - candidate.updatedAt.getTime() < minAgeMs) {
    return false;
  }
  if (
    candidate.reconcileNextAttemptAt !== null &&
    candidate.reconcileNextAttemptAt.getTime() > now.getTime()
  ) {
    return false;
  }
  return true;
}

/**
 * Pure selector ordering due reconciliation candidates oldest-updated-first, capped to `batchSize`.
 */
export function selectPaymentsDueForReconcile<T extends ReconcileCandidate>(
  candidates: readonly T[],
  now: Date,
  options?: { minAgeMs?: number; batchSize?: number },
): T[] {
  const minAgeMs = options?.minAgeMs ?? DEFAULT_RECONCILE_MIN_AGE_MS;
  const batchSize = options?.batchSize ?? 50;
  return candidates
    .filter((c) => isPaymentDueForReconcile(c, now, minAgeMs))
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
    .slice(0, batchSize);
}

/**
 * Sanitizes an error into a short, PII-free machine code for `refund.failure_code`.
 */
export function sanitizeFailureCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const raw = String((error as { code?: unknown }).code ?? "");
    const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64);
    if (cleaned.length > 0) return cleaned;
  }
  if (error instanceof Error && error.name) {
    const cleaned = error.name.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64);
    if (cleaned.length > 0) return cleaned;
  }
  return "REFUND_PROVIDER_ERROR";
}
