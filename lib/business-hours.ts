import { APP_TIMEZONE } from "./time";

export interface WeeklyHourInterval {
  /** 0 = Sunday, 1 = Monday, ..., 6 = Saturday */
  weekday: number;
  /** "HH:MM" or "HH:MM:SS" in 24h format */
  opens: string;
  /** "HH:MM" or "HH:MM:SS" in 24h format */
  closes: string;
}

export interface ClosureOverride {
  /** Local date in America/Sao_Paulo as "YYYY-MM-DD" */
  date: string;
  /** Null means closed all day */
  opens: string | null;
  /** Null means closed all day */
  closes: string | null;
  reason?: string | null;
}

export interface MinuteInterval {
  opensMin: number;
  closesMin: number;
}

export interface SaoPauloParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string;
}

const WEEKDAY_MAP: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const spFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: APP_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const TIME_PATTERN = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parses "HH:MM" or "HH:MM:SS" into minutes since midnight (0..1440).
 * Allows "24:00" as end-of-day boundary.
 */
export function parseTimeToMinutes(value: string): number {
  const match = TIME_PATTERN.exec(value.trim());
  if (!match) {
    throw new RangeError(`Invalid time string "${value}". Expected HH:MM or HH:MM:SS.`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] ? Number(match[3]) : 0;

  if (hour === 24 && minute === 0 && second === 0) {
    return 1440;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new RangeError(`Out-of-range time string "${value}".`);
  }
  return hour * 60 + minute;
}

/**
 * Formats "HH:MM:SS" or "HH:MM" to canonical "HH:MM".
 */
export function normalizeTimeHHMM(value: string): string {
  const mins = parseTimeToMinutes(value);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export interface HoursValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates weekly hours: valid weekday (0..6), valid HH:MM times, opens < closes,
 * and no overlapping intervals on the same weekday (F2-01 AC-7).
 */
export function validateNoOverlappingHours(
  intervals: readonly WeeklyHourInterval[],
): HoursValidationResult {
  const byDay = new Map<number, MinuteInterval[]>();

  for (const item of intervals) {
    if (!Number.isInteger(item.weekday) || item.weekday < 0 || item.weekday > 6) {
      return { valid: false, error: `Dia da semana inválido: ${item.weekday}.` };
    }

    let opensMin: number;
    let closesMin: number;
    try {
      opensMin = parseTimeToMinutes(item.opens);
      closesMin = parseTimeToMinutes(item.closes);
    } catch {
      return {
        valid: false,
        error: `Horário inválido (${item.opens} - ${item.closes}). Use HH:MM.`,
      };
    }

    if (opensMin >= closesMin) {
      return {
        valid: false,
        error: `Horário de abertura (${item.opens}) deve ser anterior ao fechamento (${item.closes}).`,
      };
    }

    const list = byDay.get(item.weekday) ?? [];
    list.push({ opensMin, closesMin });
    byDay.set(item.weekday, list);
  }

  for (const [weekday, list] of byDay.entries()) {
    list.sort((a, b) => a.opensMin - b.opensMin);
    for (let i = 1; i < list.length; i += 1) {
      const prev = list[i - 1]!;
      const curr = list[i]!;
      if (curr.opensMin < prev.closesMin) {
        return {
          valid: false,
          error: `Faixas de horário sobrepostas no dia ${weekday}.`,
        };
      }
    }
  }

  return { valid: true };
}

export function getSaoPauloParts(date: Date): SaoPauloParts {
  const parts = spFormatter.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "weekday":
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
      case "hour":
        hour = Number(part.value) % 24;
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
    }
  }

  const dateStr = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, weekday, hour, minute, second, dateStr };
}

export function saoPauloLocalToUtcMs(
  year: number,
  month: number,
  day: number,
  minutesFromMidnight: number,
): number {
  const extraDays = Math.floor(minutesFromMidnight / 1440);
  const remMins = minutesFromMidnight % 1440;
  const hour = Math.floor(remMins / 60);
  const minute = remMins % 60;

  // Initial UTC guess matching local wall clock
  const targetWallUtc = Date.UTC(year, month - 1, day + extraDays, hour, minute, 0, 0);

  // Compute America/Sao_Paulo offset at that instant (2 passes handles DST boundaries)
  let utcMs = targetWallUtc + 3 * 60 * 60_000;
  for (let pass = 0; pass < 2; pass += 1) {
    const actual = getSaoPauloParts(new Date(utcMs));
    const actualWallUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    const diff = targetWallUtc - actualWallUtc;
    if (diff === 0) break;
    utcMs += diff;
  }

  return utcMs;
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number; weekday: number; dateStr: string } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const dy = d.getUTCDate();
  return {
    year: y,
    month: m,
    day: dy,
    weekday: d.getUTCDay(),
    dateStr: formatYmd(y, m, dy),
  };
}

export function getEffectiveIntervalsForDay(
  hours: readonly WeeklyHourInterval[],
  closures: readonly ClosureOverride[],
  dateStr: string,
  weekday: number,
): MinuteInterval[] {
  const matchingClosures = closures.filter((c) => {
    const normalized = c.date.trim();
    return DATE_PATTERN.test(normalized) && normalized === dateStr;
  });

  if (matchingClosures.length > 0) {
    if (matchingClosures.some((c) => c.opens === null || c.closes === null)) {
      return [];
    }
    return matchingClosures
      .map((c) => ({
        opensMin: parseTimeToMinutes(c.opens!),
        closesMin: parseTimeToMinutes(c.closes!),
      }))
      .filter((i) => i.opensMin < i.closesMin)
      .sort((a, b) => a.opensMin - b.opensMin);
  }

  return hours
    .filter((h) => h.weekday === weekday)
    .map((h) => ({
      opensMin: parseTimeToMinutes(h.opens),
      closesMin: parseTimeToMinutes(h.closes),
    }))
    .filter((i) => i.opensMin < i.closesMin)
    .sort((a, b) => a.opensMin - b.opensMin);
}

/**
 * Returns true if the unit is open at the given instant in America/Sao_Paulo.
 * Intervals are half-open [opens, closes).
 */
export function isOpenAt(
  hours: readonly WeeklyHourInterval[],
  closures: readonly ClosureOverride[],
  at: Date,
): boolean {
  const local = getSaoPauloParts(at);
  const intervals = getEffectiveIntervalsForDay(
    hours,
    closures,
    local.dateStr,
    local.weekday,
  );
  const currentMin = local.hour * 60 + local.minute;
  return intervals.some(
    (interval) => currentMin >= interval.opensMin && currentMin < interval.closesMin,
  );
}

/**
 * Returns the next opening instant strictly after `from` in America/Sao_Paulo,
 * or null if no opening exists within `maxDaysToSearch` days.
 */
export function nextOpening(
  hours: readonly WeeklyHourInterval[],
  closures: readonly ClosureOverride[],
  from: Date,
  maxDaysToSearch = 366,
): Date | null {
  const start = getSaoPauloParts(from);
  const fromMs = from.getTime();

  for (let offset = 0; offset <= maxDaysToSearch; offset += 1) {
    const dayInfo = addCalendarDays(start.year, start.month, start.day, offset);
    const intervals = getEffectiveIntervalsForDay(
      hours,
      closures,
      dayInfo.dateStr,
      dayInfo.weekday,
    );

    for (const interval of intervals) {
      const openMs = saoPauloLocalToUtcMs(
        dayInfo.year,
        dayInfo.month,
        dayInfo.day,
        interval.opensMin,
      );
      if (openMs > fromMs) {
        return new Date(openMs);
      }
    }
  }

  return null;
}

/**
 * Computes the number of open business minutes between `a` and `b` in America/Sao_Paulo,
 * respecting weekly intervals (including lunch breaks) and closure/holiday overrides.
 */
export function businessMinutesBetween(
  hours: readonly WeeklyHourInterval[],
  closures: readonly ClosureOverride[],
  a: Date,
  b: Date,
): number {
  const aMs = a.getTime();
  const bMs = b.getTime();
  if (bMs <= aMs) {
    return 0;
  }

  const startLocal = getSaoPauloParts(a);
  const endLocal = getSaoPauloParts(b);

  const startUtcDay = Date.UTC(startLocal.year, startLocal.month - 1, startLocal.day);
  const endUtcDay = Date.UTC(endLocal.year, endLocal.month - 1, endLocal.day);
  const totalDays = Math.round((endUtcDay - startUtcDay) / 86_400_000);

  let totalOpenMs = 0;

  for (let offset = 0; offset <= totalDays; offset += 1) {
    const dayInfo = addCalendarDays(
      startLocal.year,
      startLocal.month,
      startLocal.day,
      offset,
    );
    const intervals = getEffectiveIntervalsForDay(
      hours,
      closures,
      dayInfo.dateStr,
      dayInfo.weekday,
    );

    for (const interval of intervals) {
      const openMs = saoPauloLocalToUtcMs(
        dayInfo.year,
        dayInfo.month,
        dayInfo.day,
        interval.opensMin,
      );
      const closeMs = saoPauloLocalToUtcMs(
        dayInfo.year,
        dayInfo.month,
        dayInfo.day,
        interval.closesMin,
      );

      const overlapStart = Math.max(openMs, aMs);
      const overlapEnd = Math.min(closeMs, bMs);
      if (overlapEnd > overlapStart) {
        totalOpenMs += overlapEnd - overlapStart;
      }
    }
  }

  return Math.floor(totalOpenMs / 60_000);
}
