import { describe, expect, it } from "vitest";
import {
  businessMinutesBetween,
  isOpenAt,
  nextOpening,
  validateNoOverlappingHours,
  type ClosureOverride,
  type WeeklyHourInterval,
} from "./business-hours";

// Seeded hours for KM 60: Mon-Sat 08:00-12:00 and 13:30-20:00, Sun closed
const KM60_HOURS: WeeklyHourInterval[] = [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
  { weekday, opens: "08:00", closes: "12:00" },
  { weekday, opens: "13:30", closes: "20:00" },
]);

// Seeded hours for Morrotes: Mon-Fri 08:00-12:00 and 13:30-18:30; Sat 08:00-12:00; Sun closed
const MORROTES_HOURS: WeeklyHourInterval[] = [
  ...[1, 2, 3, 4, 5].flatMap((weekday) => [
    { weekday, opens: "08:00", closes: "12:00" },
    { weekday, opens: "13:30", closes: "18:30" },
  ]),
  { weekday: 6, opens: "08:00", closes: "12:00" },
];

describe("F2-01 AC-4: isOpenAt and nextOpening in America/Sao_Paulo", () => {
  it("handles KM 60 Saturday lunch break (12:30 closed, 13:45 open) and nextOpening", () => {
    // 2026-12-05 is Saturday
    const sat1230 = new Date("2026-12-05T12:30:00-03:00");
    const sat1345 = new Date("2026-12-05T13:45:00-03:00");

    expect(isOpenAt(KM60_HOURS, [], sat1230)).toBe(false);
    expect(isOpenAt(KM60_HOURS, [], sat1345)).toBe(true);

    const next = nextOpening(KM60_HOURS, [], sat1230);
    expect(next?.toISOString()).toBe(new Date("2026-12-05T13:30:00-03:00").toISOString());
  });

  it("handles Morrotes Saturday afternoon closed (15:00 closed) and skips Sunday to Monday 08:00", () => {
    const sat1500 = new Date("2026-12-05T15:00:00-03:00");
    expect(isOpenAt(MORROTES_HOURS, [], sat1500)).toBe(false);

    const next = nextOpening(MORROTES_HOURS, [], sat1500);
    expect(next?.toISOString()).toBe(new Date("2026-12-07T08:00:00-03:00").toISOString());
  });

  it("respects holiday closures (full-day and special-hours overrides)", () => {
    const closures: ClosureOverride[] = [
      { date: "2026-12-07", opens: null, closes: null, reason: "Feriado" },
      { date: "2026-12-08", opens: "09:00", closes: "13:00", reason: "Plantão" },
    ];

    // Monday 2026-12-07 is a full-day holiday
    expect(isOpenAt(KM60_HOURS, closures, new Date("2026-12-07T10:00:00-03:00"))).toBe(false);

    // Tuesday 2026-12-08 has special hours 09:00-13:00
    expect(isOpenAt(KM60_HOURS, closures, new Date("2026-12-08T08:30:00-03:00"))).toBe(false);
    expect(isOpenAt(KM60_HOURS, closures, new Date("2026-12-08T10:00:00-03:00"))).toBe(true);
    expect(isOpenAt(KM60_HOURS, closures, new Date("2026-12-08T14:00:00-03:00"))).toBe(false);

    // Next opening from Monday holiday 10:00 is Tuesday 09:00
    const next = nextOpening(KM60_HOURS, closures, new Date("2026-12-07T10:00:00-03:00"));
    expect(next?.toISOString()).toBe(new Date("2026-12-08T09:00:00-03:00").toISOString());
  });

  it("handles UTC midnight boundary correctly (21:30 BRT = 00:30 next day UTC)", () => {
    // Friday 2026-12-04 19:30 BRT = 2026-12-04T22:30:00Z (KM 60 open until 20:00)
    expect(isOpenAt(KM60_HOURS, [], new Date("2026-12-04T22:30:00Z"))).toBe(true);
    // Friday 2026-12-04 21:30 BRT = 2026-12-05T00:30:00Z (closed, still Friday night in BRT)
    expect(isOpenAt(KM60_HOURS, [], new Date("2026-12-05T00:30:00Z"))).toBe(false);
  });
});

describe("F2-01 AC-5: businessMinutesBetween counts only open minutes", () => {
  it("excludes lunch break on a single day", () => {
    // Monday 2026-12-07 11:30 -> 14:00 BRT
    // Open: 11:30-12:00 (30 min) + 13:30-14:00 (30 min) = 60 min
    const a = new Date("2026-12-07T11:30:00-03:00");
    const b = new Date("2026-12-07T14:00:00-03:00");
    expect(businessMinutesBetween(KM60_HOURS, [], a, b)).toBe(60);
  });

  it("excludes overnight and Sunday across Saturday afternoon to Monday morning", () => {
    // Saturday 2026-12-05 19:30 BRT -> Monday 2026-12-07 08:45 BRT
    // KM 60 open: Sat 19:30-20:00 (30 min) + Sun (0 min) + Mon 08:00-08:45 (45 min) = 75 min
    const a = new Date("2026-12-05T19:30:00-03:00");
    const b = new Date("2026-12-07T08:45:00-03:00");
    expect(businessMinutesBetween(KM60_HOURS, [], a, b)).toBe(75);
  });

  it("returns 0 when b <= a or across a full-day holiday", () => {
    const a = new Date("2026-12-07T09:00:00-03:00");
    const b = new Date("2026-12-07T18:00:00-03:00");
    expect(businessMinutesBetween(KM60_HOURS, [], b, a)).toBe(0);
    expect(
      businessMinutesBetween(
        KM60_HOURS,
        [{ date: "2026-12-07", opens: null, closes: null }],
        a,
        b,
      ),
    ).toBe(0);
  });

  it("F3a-04 AC-5: order at 19:50 in unit closing at 20:00 does not breach 30 min SLA before 08:20 next day", () => {
    // Monday 2026-12-07 19:50 BRT (10 business min left before 20:00 close)
    const createdAt = new Date("2026-12-07T19:50:00-03:00");
    const slaMinutes = 30;

    // Next morning Tuesday 2026-12-08 at 08:05 BRT -> 10 + 5 = 15 business minutes (< 30)
    const nextDay0805 = new Date("2026-12-08T08:05:00-03:00");
    const minsAt0805 = businessMinutesBetween(KM60_HOURS, [], createdAt, nextDay0805);
    expect(minsAt0805).toBe(15);
    expect(minsAt0805 >= slaMinutes).toBe(false);

    // Next morning Tuesday 2026-12-08 at 08:19 BRT -> 10 + 19 = 29 business minutes (< 30)
    const nextDay0819 = new Date("2026-12-08T08:19:00-03:00");
    const minsAt0819 = businessMinutesBetween(KM60_HOURS, [], createdAt, nextDay0819);
    expect(minsAt0819).toBe(29);
    expect(minsAt0819 >= slaMinutes).toBe(false);

    // Next morning Tuesday 2026-12-08 at 08:20 BRT -> 10 + 20 = 30 business minutes (breaches SLA)
    const nextDay0820 = new Date("2026-12-08T08:20:00-03:00");
    const minsAt0820 = businessMinutesBetween(KM60_HOURS, [], createdAt, nextDay0820);
    expect(minsAt0820).toBe(30);
    expect(minsAt0820 >= slaMinutes).toBe(true);
  });
});

describe("F2-01 AC-7: validateNoOverlappingHours", () => {
  it("accepts non-overlapping multiple intervals on the same weekday", () => {
    expect(validateNoOverlappingHours(KM60_HOURS)).toEqual({ valid: true });
  });

  it("rejects overlapping intervals on the same weekday", () => {
    const res = validateNoOverlappingHours([
      { weekday: 1, opens: "08:00", closes: "12:00" },
      { weekday: 1, opens: "11:30", closes: "18:00" },
    ]);
    expect(res.valid).toBe(false);
  });

  it("rejects opens >= closes", () => {
    const res = validateNoOverlappingHours([
      { weekday: 2, opens: "14:00", closes: "14:00" },
    ]);
    expect(res.valid).toBe(false);
  });
});
