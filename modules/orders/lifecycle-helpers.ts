import {
  businessMinutesBetween,
  type ClosureOverride,
  type WeeklyHourInterval,
} from "@/lib/business-hours";
import type { PaymentMode } from "./dto";

/**
 * Pure helper: computes business minutes elapsed between `since` and `now`
 * and checks whether the threshold `limitMinutes` has been reached or exceeded (F3a-06 AC-1, AC-3).
 */
export function evaluateBusinessMinutesThreshold(
  hours: readonly WeeklyHourInterval[],
  closures: readonly ClosureOverride[],
  since: Date,
  now: Date,
  limitMinutes: number,
): { elapsedMinutes: number; exceeded: boolean } {
  const elapsedMinutes = businessMinutesBetween(hours, closures, since, now);
  return {
    elapsedMinutes,
    exceeded: elapsedMinutes >= limitMinutes,
  };
}

/**
 * Pure helper: returns true when an order's pickup hold window has elapsed (F3a-06 AC-4).
 */
export function isPickupHoldExpired(
  readyAt: Date,
  now: Date,
  pickupHoldHours: number,
): boolean {
  const holdMs = pickupHoldHours * 60 * 60 * 1_000;
  return now.getTime() - readyAt.getTime() >= holdMs;
}

/**
 * Pure safety guard: returns true if an order is paid (online or store payment recorded).
 * Paid orders MUST NEVER be auto-cancelled or auto-refunded by background jobs (F3a-06 AC-4).
 */
export function isOrderPaidForLifecycle(input: {
  paymentMode: PaymentMode;
  paidAt: Date | null;
  storePaymentRecordedAt: Date | null;
}): boolean {
  return (
    input.paidAt !== null ||
    input.storePaymentRecordedAt !== null ||
    input.paymentMode === "online"
  );
}
