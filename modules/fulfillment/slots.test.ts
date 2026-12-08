import { describe, expect, it } from "vitest";
import type { ClosureOverride, WeeklyHourInterval } from "@/lib/business-hours";
import type { DeliverySlotBookingInput, DeliverySlotRuleInput } from "./dto";
import {
  checkSlotRulesAgainstUnitHours,
  generateSlots,
  validateDeliverySlotRules,
} from "./slots";

// Reference week: 2026-12-07 is Monday (weekday = 1) in America/Sao_Paulo (UTC-3)
const MON_TO_SAT_HOURS: WeeklyHourInterval[] = [
  { weekday: 1, opens: "08:00", closes: "12:00" },
  { weekday: 1, opens: "13:30", closes: "20:00" },
  { weekday: 2, opens: "08:00", closes: "12:00" },
  { weekday: 2, opens: "13:30", closes: "20:00" },
  { weekday: 3, opens: "08:00", closes: "12:00" },
  { weekday: 3, opens: "13:30", closes: "20:00" },
  { weekday: 4, opens: "08:00", closes: "12:00" },
  { weekday: 4, opens: "13:30", closes: "20:00" },
  { weekday: 5, opens: "08:00", closes: "12:00" },
  { weekday: 5, opens: "13:30", closes: "20:00" },
  { weekday: 6, opens: "08:00", closes: "12:00" },
];

describe("F3d-01 AC-3: generateSlots exclusions, timezone, and horizon", () => {
  it("excludes past slots and slots starting before now + leadTimeMinutes", () => {
    // 2026-12-07 10:00 BRT = 13:00Z, leadTime = 90 min -> earliest start is 11:30 BRT
    const now = new Date("2026-12-07T13:00:00.000Z");
    const rules: DeliverySlotRuleInput[] = [
      { weekday: 1, starts: "08:00", ends: "12:00", slotMinutes: 30, capacity: 2 },
      { weekday: 1, starts: "14:00", ends: "16:00", slotMinutes: 60, capacity: 2 },
    ];

    const slots = generateSlots({
      hours: MON_TO_SAT_HOURS,
      closures: [],
      rules,
      bookings: [],
      now,
      leadTimeMinutes: 90,
      cutoffMinutes: 30,
      horizonDays: 1,
    });

    expect(slots.map((s) => `${s.date} ${s.starts}-${s.ends}`)).toEqual([
      "2026-12-07 11:30-12:00",
      "2026-12-07 14:00-15:00",
      "2026-12-07 15:00-16:00",
    ]);
  });

  it("excludes same-day slots starting after [lastClose - cutoffMinutes] and all same-day slots when now >= cutoff", () => {
    // Monday closes at 20:00, cutoffMinutes = 30 -> cutoff is 19:30 BRT
    const rules: DeliverySlotRuleInput[] = [
      { weekday: 1, starts: "18:00", ends: "20:00", slotMinutes: 20, capacity: 2 },
      { weekday: 2, starts: "09:00", ends: "10:00", slotMinutes: 60, capacity: 2 },
    ];

    // At 10:00 BRT: 19:40-20:00 starts after 19:30 cutoff -> excluded; 19:20-19:40 included
    const morningSlots = generateSlots({
      hours: MON_TO_SAT_HOURS,
      closures: [],
      rules,
      bookings: [],
      now: new Date("2026-12-07T13:00:00.000Z"), // 10:00 BRT
      leadTimeMinutes: 0,
      cutoffMinutes: 30,
      horizonDays: 2,
    });
    const mondayStarts = morningSlots
      .filter((s) => s.date === "2026-12-07")
      .map((s) => s.starts);
    expect(mondayStarts).toContain("19:20");
    expect(mondayStarts).not.toContain("19:40");

    // At 19:30 BRT (exact cutoff): no same-day slots, Tuesday still available
    const atCutoffSlots = generateSlots({
      hours: MON_TO_SAT_HOURS,
      closures: [],
      rules,
      bookings: [],
      now: new Date("2026-12-07T22:30:00.000Z"), // 19:30 BRT
      leadTimeMinutes: 0,
      cutoffMinutes: 30,
      horizonDays: 2,
    });
    expect(atCutoffSlots.filter((s) => s.date === "2026-12-07")).toEqual([]);
    expect(atCutoffSlots.map((s) => `${s.date} ${s.starts}-${s.ends}`)).toEqual([
      "2026-12-08 09:00-10:00",
    ]);
  });

  it("excludes slots outside unit hours (lunch break, after close, closed Sunday) and partial slots", () => {
    const rules: DeliverySlotRuleInput[] = [
      // Spans lunch break 12:00-13:30 and ends at 14:30 with 60-min slots:
      // 11:00-12:00 fits; 12:00-13:00 (lunch) excluded; 13:00-14:00 (starts before 13:30) excluded;
      // 14:00-14:30 partial (< 60 min) excluded.
      { weekday: 1, starts: "11:00", ends: "14:30", slotMinutes: 60, capacity: 2 },
      // Sunday rule when unit has no Sunday hours
      { weekday: 0, starts: "09:00", ends: "12:00", slotMinutes: 60, capacity: 2 },
    ];

    const slots = generateSlots({
      hours: MON_TO_SAT_HOURS,
      closures: [],
      rules,
      bookings: [],
      now: new Date("2026-12-07T11:00:00.000Z"), // Mon 08:00 BRT
      leadTimeMinutes: 0,
      cutoffMinutes: 0,
      horizonDays: 7,
    });

    expect(slots.map((s) => `${s.date} ${s.starts}-${s.ends}`)).toEqual([
      "2026-12-07 11:00-12:00",
    ]);
  });

  it("respects full-day and partial unit_closure overrides", () => {
    const rules: DeliverySlotRuleInput[] = [
      { weekday: 2, starts: "08:00", ends: "12:00", slotMinutes: 60, capacity: 2 },
      { weekday: 3, starts: "08:00", ends: "12:00", slotMinutes: 60, capacity: 2 },
    ];
    const closures: ClosureOverride[] = [
      // Tuesday 2026-12-08 closed all day
      { date: "2026-12-08", opens: null, closes: null, reason: "Feriado" },
      // Wednesday 2026-12-09 reduced hours 09:00-11:00
      { date: "2026-12-09", opens: "09:00", closes: "11:00", reason: "Horário especial" },
    ];

    const slots = generateSlots({
      hours: MON_TO_SAT_HOURS,
      closures,
      rules,
      bookings: [],
      now: new Date("2026-12-07T11:00:00.000Z"), // Mon 08:00 BRT
      leadTimeMinutes: 0,
      cutoffMinutes: 0,
      horizonDays: 4,
    });

    expect(slots.map((s) => `${s.date} ${s.starts}-${s.ends}`)).toEqual([
      "2026-12-09 09:00-10:00",
      "2026-12-09 10:00-11:00",
    ]);
  });

  it("handles America/Sao_Paulo day rollover vs UTC (23:30 BRT = 02:30Z next day) and 7-day horizon", () => {
    // 2026-12-08 23:30 BRT is 2026-12-09T02:30:00.000Z
    // Local today is Tuesday 2026-12-08; 7-day horizon is Dec 08..Dec 14 (Dec 15 excluded)
    const now = new Date("2026-12-09T02:30:00.000Z");
    const rules: DeliverySlotRuleInput[] = [
      { weekday: 1, starts: "09:00", ends: "10:00", slotMinutes: 60, capacity: 2 },
      { weekday: 2, starts: "09:00", ends: "10:00", slotMinutes: 60, capacity: 2 },
      { weekday: 3, starts: "09:00", ends: "10:00", slotMinutes: 60, capacity: 2 },
    ];

    const slots = generateSlots({
      hours: MON_TO_SAT_HOURS,
      closures: [],
      rules,
      bookings: [],
      now,
      leadTimeMinutes: 0,
      cutoffMinutes: 30,
      horizonDays: 7,
    });

    // Dec 08 (Tue) is past 23:30; Dec 09 (Wed) and Dec 14 (Mon) are within 7 days; Dec 15 (Tue) is day 8 -> excluded
    expect(slots.map((s) => `${s.date} ${s.starts}-${s.ends}`)).toEqual([
      "2026-12-09 09:00-10:00",
      "2026-12-14 09:00-10:00",
    ]);
    // Verify UTC timestamp of 2026-12-09 09:00 BRT = 2026-12-09T12:00:00.000Z
    expect(slots[0]!.startsAt.toISOString()).toBe("2026-12-09T12:00:00.000Z");
    expect(slots[0]!.endsAt.toISOString()).toBe("2026-12-09T13:00:00.000Z");
  });
});

describe("F3d-01 AC-4: slot capacity and booking statuses", () => {
  const now = new Date("2026-12-07T11:00:00.000Z"); // Mon 08:00 BRT
  const rules: DeliverySlotRuleInput[] = [
    { weekday: 1, starts: "10:00", ends: "12:00", slotMinutes: 60, capacity: 2 },
  ];

  it("hides slot with capacity 2 when 2 active bookings (tentative + confirmed) exist, keeps slot with 1, and ignores released", () => {
    const bookings: DeliverySlotBookingInput[] = [
      // 10:00-11:00 has 1 tentative + 1 confirmed = 2 -> FULL
      { slotDate: "2026-12-07", starts: "10:00", ends: "11:00", status: "tentative" },
      { slotDate: "2026-12-07", starts: "10:00:00", ends: "11:00:00", status: "confirmed" },
      // 11:00-12:00 has 1 confirmed + 2 released -> only 1 counts -> AVAILABLE (remaining 1)
      { slotDate: "2026-12-07", starts: "11:00", ends: "12:00", status: "confirmed" },
      { slotDate: "2026-12-07", starts: "11:00", ends: "12:00", status: "released" },
      { slotDate: "2026-12-07", starts: "11:00", ends: "12:00", status: "released" },
    ];

    const slots = generateSlots({
      hours: MON_TO_SAT_HOURS,
      closures: [],
      rules,
      bookings,
      now,
      leadTimeMinutes: 0,
      cutoffMinutes: 30,
      horizonDays: 1,
    });

    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      date: "2026-12-07",
      starts: "11:00",
      ends: "12:00",
      capacity: 2,
      bookedCount: 1,
      remainingCapacity: 1,
    });
  });
});

describe("F3d-01 slot rule validation and unit-hours warning", () => {
  it("rejects overlapping slot rules on the same weekday (decision g)", () => {
    const res = validateDeliverySlotRules([
      { weekday: 1, starts: "09:00", ends: "11:00", slotMinutes: 60, capacity: 2 },
      { weekday: 1, starts: "10:30", ends: "12:00", slotMinutes: 30, capacity: 2 },
    ]);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/sobrepostas/i);
  });

  it("allows adjacent non-overlapping slot rules on the same weekday", () => {
    const res = validateDeliverySlotRules([
      { weekday: 1, starts: "09:00", ends: "11:00", slotMinutes: 60, capacity: 2 },
      { weekday: 1, starts: "11:00", ends: "12:00", slotMinutes: 30, capacity: 2 },
    ]);
    expect(res).toEqual({ valid: true });
  });

  it("rejects rule whose window is shorter than slotMinutes", () => {
    const res = validateDeliverySlotRules([
      { weekday: 1, starts: "09:00", ends: "09:30", slotMinutes: 60, capacity: 2 },
    ]);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/menor que a duração/i);
  });

  it("warns without blocking when slot rule falls outside unit hours", () => {
    const warnings = checkSlotRulesAgainstUnitHours(
      [
        { weekday: 1, starts: "08:00", ends: "12:00", slotMinutes: 60, capacity: 2 },
        { weekday: 1, starts: "19:00", ends: "21:00", slotMinutes: 60, capacity: 2 },
        { weekday: 0, starts: "09:00", ends: "11:00", slotMinutes: 60, capacity: 2 },
      ],
      MON_TO_SAT_HOURS,
    );

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/Segunda-feira.*19:00–21:00/);
    expect(warnings[1]).toMatch(/Domingo.*09:00–11:00/);
  });
});
