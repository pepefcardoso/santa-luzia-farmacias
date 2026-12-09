import {
  addCalendarDays,
  getEffectiveIntervalsForDay,
  getSaoPauloParts,
  normalizeTimeHHMM,
  parseTimeToMinutes,
  saoPauloLocalToUtcMs,
  type ClosureOverride,
  type WeeklyHourInterval,
} from "@/lib/business-hours";
import type {
  DeliveryScheduleDayDto,
  DeliveryScheduleSlotDto,
  DeliveryScheduleViewMode,
  DeliverySlotBookingInput,
  DeliverySlotRuleInput,
  GeneratedDeliverySlot,
} from "./dto";

const WEEKDAY_NAMES_PT = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
] as const;

export interface SlotRulesValidationResult {
  readonly valid: boolean;
  readonly error?: string;
}

/**
 * Validates delivery slot rules: valid weekday, starts < ends, slotMinutes > 0,
 * capacity >= 1, at least one full slot fits in the rule window, and no overlapping
 * rules on the same weekday (F3d-01).
 */
export function validateDeliverySlotRules(
  rules: readonly DeliverySlotRuleInput[],
): SlotRulesValidationResult {
  const byWeekday = new Map<
    number,
    Array<{ startsMin: number; endsMin: number; starts: string; ends: string }>
  >();

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]!;
    if (
      !Number.isInteger(rule.weekday) ||
      rule.weekday < 0 ||
      rule.weekday > 6
    ) {
      return {
        valid: false,
        error: `Regra ${i + 1}: dia da semana inválido (${rule.weekday}).`,
      };
    }

    let startsMin: number;
    let endsMin: number;
    try {
      startsMin = parseTimeToMinutes(rule.starts);
      endsMin = parseTimeToMinutes(rule.ends);
    } catch {
      return {
        valid: false,
        error: `Regra ${i + 1}: horário inválido (${rule.starts} - ${rule.ends}). Use HH:MM.`,
      };
    }

    if (startsMin >= endsMin) {
      return {
        valid: false,
        error: `Regra ${i + 1}: o início (${rule.starts}) deve ser anterior ao fim (${rule.ends}).`,
      };
    }

    if (!Number.isInteger(rule.slotMinutes) || rule.slotMinutes <= 0) {
      return {
        valid: false,
        error: `Regra ${i + 1}: a duração do slot deve ser maior que zero.`,
      };
    }

    if (endsMin - startsMin < rule.slotMinutes) {
      return {
        valid: false,
        error: `Regra ${i + 1}: a janela (${rule.starts}–${rule.ends}) é menor que a duração do slot (${rule.slotMinutes} min).`,
      };
    }

    if (!Number.isInteger(rule.capacity) || rule.capacity < 1) {
      return {
        valid: false,
        error: `Regra ${i + 1}: a capacidade deve ser pelo menos 1.`,
      };
    }

    const list = byWeekday.get(rule.weekday) ?? [];
    list.push({
      startsMin,
      endsMin,
      starts: normalizeTimeHHMM(rule.starts),
      ends: normalizeTimeHHMM(rule.ends),
    });
    byWeekday.set(rule.weekday, list);
  }

  for (const [weekday, list] of byWeekday.entries()) {
    list.sort((a, b) => a.startsMin - b.startsMin);
    for (let i = 1; i < list.length; i += 1) {
      const prev = list[i - 1]!;
      const curr = list[i]!;
      if (curr.startsMin < prev.endsMin) {
        const dayName = WEEKDAY_NAMES_PT[weekday] ?? `Dia ${weekday}`;
        return {
          valid: false,
          error: `Janelas de entrega sobrepostas em ${dayName} (${prev.starts}–${prev.ends} e ${curr.starts}–${curr.ends}).`,
        };
      }
    }
  }

  return { valid: true };
}

/**
 * Checks whether each delivery slot rule falls entirely within the unit's weekly
 * business hours. Returns non-blocking PT-BR warning messages for any rule that
 * falls outside unit hours (F3d-01).
 */
export function checkSlotRulesAgainstUnitHours(
  rules: readonly DeliverySlotRuleInput[],
  unitHours: readonly WeeklyHourInterval[],
): string[] {
  const warnings: string[] = [];

  for (const rule of rules) {
    const startsMin = parseTimeToMinutes(rule.starts);
    const endsMin = parseTimeToMinutes(rule.ends);
    const dayIntervals = unitHours
      .filter((h) => h.weekday === rule.weekday)
      .map((h) => ({
        opensMin: parseTimeToMinutes(h.opens),
        closesMin: parseTimeToMinutes(h.closes),
      }));

    const covered = dayIntervals.some(
      (interval) =>
        startsMin >= interval.opensMin && endsMin <= interval.closesMin,
    );

    if (!covered) {
      const dayName = WEEKDAY_NAMES_PT[rule.weekday] ?? `Dia ${rule.weekday}`;
      warnings.push(
        `Aviso: a janela de ${dayName} (${normalizeTimeHHMM(rule.starts)}–${normalizeTimeHHMM(rule.ends)}) está fora do horário de funcionamento da unidade.`,
      );
    }
  }

  return warnings;
}

function formatMinutesAsHHMM(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export interface GenerateSlotsInput {
  readonly hours: readonly WeeklyHourInterval[];
  readonly closures: readonly ClosureOverride[];
  readonly rules: readonly DeliverySlotRuleInput[];
  readonly bookings: readonly DeliverySlotBookingInput[];
  readonly now: Date;
  readonly leadTimeMinutes: number;
  readonly cutoffMinutes: number;
  readonly horizonDays?: number;
}

/**
 * Pure delivery slot generator in America/Sao_Paulo (F3d-01 AC-3, AC-4).
 *
 * Excludes:
 * - past slots (`slotStartMs <= nowMs`)
 * - slots within `leadTimeMinutes` (`slotStartMs < nowMs + leadTimeMinutes * 60_000`)
 * - same-day slots after cutoff (`nowMs >= lastCloseMs - cutoffMinutes * 60_000` OR
 *   `slotStartMin > lastCloseMin - cutoffMinutes`)
 * - slots not completely contained inside an effective unit opening interval (respecting `unit_closure`)
 * - partial slots that do not fit `slotMinutes` inside the rule window
 * - full slots where `tentative` + `confirmed` bookings >= `capacity` (`released` does not count).
 */
export function generateSlots(
  input: GenerateSlotsInput,
): GeneratedDeliverySlot[] {
  const {
    hours,
    closures,
    rules,
    bookings,
    now,
    leadTimeMinutes,
    cutoffMinutes,
    horizonDays = 7,
  } = input;

  if (horizonDays <= 0 || rules.length === 0) {
    return [];
  }

  const nowMs = now.getTime();
  const minStartMs = nowMs + Math.max(0, leadTimeMinutes) * 60_000;
  const effectiveCutoffMin = Math.max(0, cutoffMinutes);
  const startLocal = getSaoPauloParts(now);

  // Index active bookings ("tentative" + "confirmed"; "released" does not count)
  const bookingCounts = new Map<string, number>();
  for (const booking of bookings) {
    if (booking.status !== "tentative" && booking.status !== "confirmed") {
      continue;
    }
    const key = `${booking.slotDate.trim()}|${normalizeTimeHHMM(booking.starts)}|${normalizeTimeHHMM(booking.ends)}`;
    bookingCounts.set(key, (bookingCounts.get(key) ?? 0) + 1);
  }

  const result: GeneratedDeliverySlot[] = [];

  for (let offset = 0; offset < horizonDays; offset += 1) {
    const dayInfo = addCalendarDays(
      startLocal.year,
      startLocal.month,
      startLocal.day,
      offset,
    );

    const openIntervals = getEffectiveIntervalsForDay(
      hours,
      closures,
      dayInfo.dateStr,
      dayInfo.weekday,
    );
    if (openIntervals.length === 0) {
      continue;
    }

    const lastCloseMin = Math.max(...openIntervals.map((i) => i.closesMin));
    const cutoffMinOfDay = lastCloseMin - effectiveCutoffMin;

    if (offset === 0) {
      const cutoffMs = saoPauloLocalToUtcMs(
        dayInfo.year,
        dayInfo.month,
        dayInfo.day,
        cutoffMinOfDay,
      );
      if (nowMs >= cutoffMs) {
        continue;
      }
    }

    const dayRules = rules.filter((r) => r.weekday === dayInfo.weekday);

    for (const rule of dayRules) {
      if (rule.slotMinutes <= 0 || rule.capacity < 1) {
        continue;
      }

      const ruleStartMin = parseTimeToMinutes(rule.starts);
      const ruleEndMin = parseTimeToMinutes(rule.ends);
      if (ruleStartMin >= ruleEndMin) {
        continue;
      }

      for (
        let slotStartMin = ruleStartMin;
        slotStartMin + rule.slotMinutes <= ruleEndMin;
        slotStartMin += rule.slotMinutes
      ) {
        const slotEndMin = slotStartMin + rule.slotMinutes;

        // Same-day cutoff: no slot on the current day starts after [lastClose - cutoffMinutes]
        if (offset === 0 && slotStartMin > cutoffMinOfDay) {
          continue;
        }

        // Must be completely contained in an effective open interval of the unit
        const fitsInOpenHours = openIntervals.some(
          (interval) =>
            slotStartMin >= interval.opensMin &&
            slotEndMin <= interval.closesMin,
        );
        if (!fitsInOpenHours) {
          continue;
        }

        const slotStartMs = saoPauloLocalToUtcMs(
          dayInfo.year,
          dayInfo.month,
          dayInfo.day,
          slotStartMin,
        );
        const slotEndMs = saoPauloLocalToUtcMs(
          dayInfo.year,
          dayInfo.month,
          dayInfo.day,
          slotEndMin,
        );

        // Exclude past slots and slots within leadTimeMinutes
        if (slotStartMs <= nowMs || slotStartMs < minStartMs) {
          continue;
        }

        const startsStr = formatMinutesAsHHMM(slotStartMin);
        const endsStr = formatMinutesAsHHMM(slotEndMin);
        const bookingKey = `${dayInfo.dateStr}|${startsStr}|${endsStr}`;
        const bookedCount = bookingCounts.get(bookingKey) ?? 0;

        if (bookedCount >= rule.capacity) {
          continue;
        }

        result.push({
          date: dayInfo.dateStr,
          starts: startsStr,
          ends: endsStr,
          startsAt: new Date(slotStartMs),
          endsAt: new Date(slotEndMs),
          capacity: rule.capacity,
          bookedCount,
          remainingCapacity: rule.capacity - bookedCount,
        });
      }
    }
  }

  result.sort((a, b) => {
    const startDiff = a.startsAt.getTime() - b.startsAt.getTime();
    if (startDiff !== 0) return startDiff;
    return a.endsAt.getTime() - b.endsAt.getTime();
  });

  return result;
}

function parseYmdParts(
  dateStr: string,
): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * Resolves the date range `[startDate, endDate]` in `America/Sao_Paulo` for the
 * admin deliveries day/week view (F3d-04 AC-1, Decision f).
 *
 * Week starts on **Monday** (segunda-feira, ISO-8601 / Brazilian commercial standard).
 */
export function resolveScheduleDateRange(params: {
  view: DeliveryScheduleViewMode;
  date?: string;
  now: Date;
}): { anchorDate: string; startDate: string; endDate: string; daysCount: number } {
  const localNow = getSaoPauloParts(params.now);
  const parsed = params.date ? parseYmdParts(params.date) : null;
  const baseYear = parsed ? parsed.year : localNow.year;
  const baseMonth = parsed ? parsed.month : localNow.month;
  const baseDay = parsed ? parsed.day : localNow.day;

  const anchorInfo = addCalendarDays(baseYear, baseMonth, baseDay, 0);

  if (params.view === "day") {
    return {
      anchorDate: anchorInfo.dateStr,
      startDate: anchorInfo.dateStr,
      endDate: anchorInfo.dateStr,
      daysCount: 1,
    };
  }

  // Monday = 1 .. Saturday = 6, Sunday = 0 -> offset back to Monday
  const daysSinceMonday = (anchorInfo.weekday + 6) % 7;
  const monday = addCalendarDays(
    anchorInfo.year,
    anchorInfo.month,
    anchorInfo.day,
    -daysSinceMonday,
  );
  const sunday = addCalendarDays(monday.year, monday.month, monday.day, 6);

  return {
    anchorDate: anchorInfo.dateStr,
    startDate: monday.dateStr,
    endDate: sunday.dateStr,
    daysCount: 7,
  };
}

/**
 * Pure builder for the admin deliveries schedule view by day or week (F3d-04 AC-1, Decision f).
 *
 * - Counts ONLY active (`tentative` + `confirmed`) bookings; `released` bookings never count.
 * - Capacity comes from current `delivery_slot_rule` rules (for past dates or altered rules,
 *   current rules are shown; active bookings whose slot is no longer in current rules are
 *   still included with `capacity = 0` and `fromLegacyRule = true` so no delivery is hidden).
 */
export function buildDeliverySlotScheduleView(params: {
  view: DeliveryScheduleViewMode;
  date?: string;
  rules: readonly DeliverySlotRuleInput[];
  bookings: readonly DeliverySlotBookingInput[];
  now: Date;
}): {
  anchorDate: string;
  startDate: string;
  endDate: string;
  days: DeliveryScheduleDayDto[];
} {
  const range = resolveScheduleDateRange({
    view: params.view,
    date: params.date,
    now: params.now,
  });

  const startParts = parseYmdParts(range.startDate)!;

  // Group active bookings ("tentative" | "confirmed") by date -> "starts|ends" -> count
  const activeByDate = new Map<string, Map<string, number>>();
  for (const booking of params.bookings) {
    if (booking.status !== "tentative" && booking.status !== "confirmed") {
      continue;
    }
    const dateKey = booking.slotDate.trim();
    const slotKey = `${normalizeTimeHHMM(booking.starts)}|${normalizeTimeHHMM(booking.ends)}`;
    let map = activeByDate.get(dateKey);
    if (!map) {
      map = new Map<string, number>();
      activeByDate.set(dateKey, map);
    }
    map.set(slotKey, (map.get(slotKey) ?? 0) + 1);
  }

  const days: DeliveryScheduleDayDto[] = [];

  for (let offset = 0; offset < range.daysCount; offset += 1) {
    const dayInfo = addCalendarDays(
      startParts.year,
      startParts.month,
      startParts.day,
      offset,
    );
    const dayBookings = activeByDate.get(dayInfo.dateStr) ?? new Map<string, number>();
    const seenKeys = new Set<string>();
    const slots: DeliveryScheduleSlotDto[] = [];

    const dayRules = params.rules
      .filter((r) => r.weekday === dayInfo.weekday)
      .sort((a, b) => a.starts.localeCompare(b.starts));

    for (const rule of dayRules) {
      if (rule.slotMinutes <= 0 || rule.capacity < 1) {
        continue;
      }
      const ruleStartMin = parseTimeToMinutes(rule.starts);
      const ruleEndMin = parseTimeToMinutes(rule.ends);
      if (ruleStartMin >= ruleEndMin) {
        continue;
      }

      for (
        let slotStartMin = ruleStartMin;
        slotStartMin + rule.slotMinutes <= ruleEndMin;
        slotStartMin += rule.slotMinutes
      ) {
        const starts = formatMinutesAsHHMM(slotStartMin);
        const ends = formatMinutesAsHHMM(slotStartMin + rule.slotMinutes);
        const key = `${starts}|${ends}`;
        seenKeys.add(key);

        const bookedCount = dayBookings.get(key) ?? 0;
        slots.push({
          date: dayInfo.dateStr,
          starts,
          ends,
          capacity: rule.capacity,
          bookedCount,
          remainingCapacity: Math.max(0, rule.capacity - bookedCount),
          isFull: bookedCount >= rule.capacity,
          fromLegacyRule: false,
        });
      }
    }

    // Include any active bookings from slots that were later removed/modified in rules
    for (const [key, bookedCount] of dayBookings.entries()) {
      if (seenKeys.has(key) || bookedCount <= 0) continue;
      const [starts, ends] = key.split("|");
      if (!starts || !ends) continue;
      slots.push({
        date: dayInfo.dateStr,
        starts,
        ends,
        capacity: 0,
        bookedCount,
        remainingCapacity: 0,
        isFull: true,
        fromLegacyRule: true,
      });
    }

    slots.sort((a, b) =>
      a.starts !== b.starts
        ? a.starts.localeCompare(b.starts)
        : a.ends.localeCompare(b.ends),
    );

    const totalBooked = slots.reduce((sum, s) => sum + s.bookedCount, 0);
    const totalCapacity = slots.reduce((sum, s) => sum + s.capacity, 0);

    days.push({
      date: dayInfo.dateStr,
      weekday: dayInfo.weekday,
      weekdayLabel: WEEKDAY_NAMES_PT[dayInfo.weekday] ?? `Dia ${dayInfo.weekday}`,
      slots,
      totalBooked,
      totalCapacity,
    });
  }

  return {
    anchorDate: range.anchorDate,
    startDate: range.startDate,
    endDate: range.endDate,
    days,
  };
}
