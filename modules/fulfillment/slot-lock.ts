import { createHash } from "node:crypto";
import { normalizeTimeHHMM } from "@/lib/business-hours";

/**
 * Pure, deterministic derivation of the two signed 32-bit integer keys passed to
 * PostgreSQL `pg_advisory_xact_lock(k1, k2)` for a delivery slot (F3d-03 AC-1).
 *
 * Uses SHA-256 over a namespaced canonical tuple (`unitId | slotDate | starts | ends`)
 * so locks for different units, dates, or time windows are independent and collision-resistant
 * (64 bits across two int4 keys).
 *
 * Lock ordering invariant (Decision a):
 * Always acquire delivery slot advisory locks BEFORE any inventory/stock reservation lock
 * within a transaction to prevent deadlocks.
 */
export function deriveSlotLockKeys(
  unitId: string,
  slotDate: string,
  starts: string,
  ends: string,
): readonly [number, number] {
  const canonical = `delivery_slot:${unitId.trim().toLowerCase()}|${slotDate.trim()}|${normalizeTimeHHMM(starts)}|${normalizeTimeHHMM(ends)}`;
  const digest = createHash("sha256").update(canonical, "utf8").digest();
  return [digest.readInt32BE(0), digest.readInt32BE(4)] as const;
}
