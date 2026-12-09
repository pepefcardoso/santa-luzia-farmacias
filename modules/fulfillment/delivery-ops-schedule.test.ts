import { describe, expect, it } from "vitest";
import { deriveSlotLockKeys, sortSlotLockKeys } from "./slot-lock";
import {
  buildDeliverySlotScheduleView,
  resolveScheduleDateRange,
} from "./slots";

describe("F3d-04 AC-1: delivery slot schedule view (unit)", () => {
  it("resolves America/Sao_Paulo day rollover and Monday-start week range", () => {
    // 2026-12-10T01:30:00Z = 2026-12-09 22:30 America/Sao_Paulo (Wednesday)
    const now = new Date("2026-12-10T01:30:00.000Z");

    const dayRange = resolveScheduleDateRange({ view: "day", now });
    expect(dayRange).toEqual({
      anchorDate: "2026-12-09",
      startDate: "2026-12-09",
      endDate: "2026-12-09",
      daysCount: 1,
    });

    // Week of Wednesday 2026-12-09 -> Monday 2026-12-07 to Sunday 2026-12-13
    const weekRange = resolveScheduleDateRange({ view: "week", now });
    expect(weekRange).toEqual({
      anchorDate: "2026-12-09",
      startDate: "2026-12-07",
      endDate: "2026-12-13",
      daysCount: 7,
    });

    // Sunday 2026-12-13 still belongs to Monday 2026-12-07 .. Sunday 2026-12-13
    const sundayWeek = resolveScheduleDateRange({
      view: "week",
      date: "2026-12-13",
      now,
    });
    expect(sundayWeek.startDate).toBe("2026-12-07");
    expect(sundayWeek.endDate).toBe("2026-12-13");
  });

  it("counts tentative + confirmed bookings, ignores released, and keeps legacy-rule bookings visible", () => {
    const now = new Date("2026-12-09T12:00:00.000Z"); // Wed 09:00 BRT
    const view = buildDeliverySlotScheduleView({
      view: "day",
      date: "2026-12-09",
      now,
      rules: [
        {
          weekday: 3, // Wednesday
          starts: "14:00",
          ends: "18:00",
          slotMinutes: 120,
          capacity: 2,
        },
      ],
      bookings: [
        {
          slotDate: "2026-12-09",
          starts: "14:00",
          ends: "16:00",
          status: "tentative",
        },
        {
          slotDate: "2026-12-09",
          starts: "14:00",
          ends: "16:00",
          status: "confirmed",
        },
        {
          slotDate: "2026-12-09",
          starts: "14:00",
          ends: "16:00",
          status: "released",
        },
        {
          slotDate: "2026-12-09",
          starts: "16:00",
          ends: "18:00",
          status: "released",
        },
        // Active booking from a slot rule that was later removed
        {
          slotDate: "2026-12-09",
          starts: "09:00",
          ends: "11:00",
          status: "confirmed",
        },
      ],
    });

    expect(view.days).toHaveLength(1);
    const day = view.days[0]!;
    expect(day.date).toBe("2026-12-09");
    expect(day.totalBooked).toBe(3);
    expect(day.totalCapacity).toBe(4);
    expect(day.slots).toEqual([
      {
        date: "2026-12-09",
        starts: "09:00",
        ends: "11:00",
        capacity: 0,
        bookedCount: 1,
        remainingCapacity: 0,
        isFull: true,
        fromLegacyRule: true,
      },
      {
        date: "2026-12-09",
        starts: "14:00",
        ends: "16:00",
        capacity: 2,
        bookedCount: 2,
        remainingCapacity: 0,
        isFull: true,
        fromLegacyRule: false,
      },
      {
        date: "2026-12-09",
        starts: "16:00",
        ends: "18:00",
        capacity: 2,
        bookedCount: 0,
        remainingCapacity: 2,
        isFull: false,
        fromLegacyRule: false,
      },
    ]);
  });
});

describe("F3d-04 AC-2: deterministic advisory lock key ordering (unit)", () => {
  it("produces identical lock order for A->B and B->A and deduplicates identical keys", () => {
    const unitId = "11111111-1111-4111-8111-111111111111";
    const keyA = deriveSlotLockKeys(unitId, "2026-12-09", "14:00", "16:00");
    const keyB = deriveSlotLockKeys(unitId, "2026-12-09", "16:00", "18:00");

    const orderAB = sortSlotLockKeys([keyA, keyB]);
    const orderBA = sortSlotLockKeys([keyB, keyA]);

    expect(orderAB).toEqual(orderBA);
    expect(orderAB).toHaveLength(2);
    expect(
      orderAB[0]![0] < orderAB[1]![0] ||
        (orderAB[0]![0] === orderAB[1]![0] && orderAB[0]![1] < orderAB[1]![1]),
    ).toBe(true);

    expect(sortSlotLockKeys([keyA, keyA])).toEqual([keyA]);
  });
});
