import type { JobScheduleDefinition, JobScheduleEvery } from "./dto";

const BASE_BACKOFF_MS = 10_000;
const MAX_BACKOFF_MS = 15 * 60 * 1_000;

/**
 * Exponential retry backoff: `min(10s * 2^attempts, 15 min)` (F3-00).
 */
export function computeBackoffMs(attempts: number): number {
  const safeAttempts = Math.max(1, Math.floor(attempts));
  return Math.min(BASE_BACKOFF_MS * 2 ** safeAttempts, MAX_BACKOFF_MS);
}

const INTERVAL_MS: Record<JobScheduleEvery, number> = {
  "1m": 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
};

const SAO_PAULO_PARTS_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function getSaoPauloLocalParts(now: Date): {
  dateStr: string;
  hhmm: string;
} {
  const parts = SAO_PAULO_PARTS_FORMATTER.formatToParts(now);
  const byType: Record<string, string> = {};
  for (const p of parts) {
    byType[p.type] = p.value;
  }
  const year = byType.year ?? "1970";
  const month = byType.month ?? "01";
  const day = byType.day ?? "01";
  const rawHour = byType.hour ?? "00";
  const hour = rawHour === "24" ? "00" : rawHour;
  const minute = byType.minute ?? "00";
  return {
    dateStr: `${year}-${month}-${day}`,
    hhmm: `${hour}:${minute}`,
  };
}

/**
 * Computes the deterministic slot identifier for a schedule at `now` (F3-00 AC-6).
 *
 * - `every`: floors `now` to the interval boundary in UTC (ISO string).
 * - `dailyAt`: returns today's `America/Sao_Paulo` slot (`YYYY-MM-DDTHH:MM-03:00`) once
 *   local time has reached `dailyAt`; returns `null` before `dailyAt` (no backfill of prior days).
 */
export function computeScheduleSlot(
  schedule: JobScheduleDefinition,
  now: Date,
): string | null {
  if ("every" in schedule) {
    const step = INTERVAL_MS[schedule.every];
    const slotStartMs = Math.floor(now.getTime() / step) * step;
    return new Date(slotStartMs).toISOString();
  }

  const { dateStr, hhmm } = getSaoPauloLocalParts(now);
  if (hhmm < schedule.dailyAt) {
    return null;
  }
  return `${dateStr}T${schedule.dailyAt}:00-03:00`;
}

/**
 * Builds the deterministic `dedupe_key` (`<name>@<slot>`) for a scheduled job.
 */
export function buildScheduleDedupeKey(
  schedule: JobScheduleDefinition,
  now: Date,
): string | null {
  const slot = computeScheduleSlot(schedule, now);
  if (!slot) {
    return null;
  }
  return `${schedule.name}@${slot}`;
}
