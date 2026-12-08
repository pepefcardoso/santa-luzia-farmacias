import { describe, expect, it } from "vitest";
import type {
  ClosureOverride,
  WeeklyHourInterval,
} from "@/lib/business-hours";
import {
  evaluateBusinessMinutesThreshold,
  isOrderPaidForLifecycle,
  isPickupHoldExpired,
} from "./lifecycle-helpers";

// KM 60 schedule: Mon-Sat 08:00-12:00 and 13:30-20:00 (10.5h = 630 business min/day), Sun closed
const KM60_HOURS: WeeklyHourInterval[] = [1, 2, 3, 4, 5, 6].flatMap(
  (weekday) => [
    { weekday, opens: "08:00", closes: "12:00" },
    { weekday, opens: "13:30", closes: "20:00" },
  ],
);

describe("F3a-06 AC-1 & AC-4: order lifecycle pure helpers (unit)", () => {
  it("AC-1: business-minute cutoff ignores lunch break and overnight closed hours", () => {
    // Created Monday 2026-12-07 11:30 BRT (14:30 UTC)
    // Morning open left: 30 min (11:30-12:00). Lunch 12:00-13:30 = 0 min.
    // Afternoon: 13:30-20:00 = 390 min. End of Mon = 420 min (7h).
    // Tuesday 08:00-12:00 = 240 min -> cumulative 660 min (11h).
    // Tuesday 13:30-14:30 = 60 min -> cumulative 720 min (12h).
    const createdAt = new Date("2026-12-07T14:30:00.000Z"); // Mon 11:30 BRT

    // Mon 13:45 BRT -> 30 (morning) + 15 (afternoon) = 45 business min (lunch excluded)
    const afterLunch = evaluateBusinessMinutesThreshold(
      KM60_HOURS,
      [],
      createdAt,
      new Date("2026-12-07T16:45:00.000Z"),
      60,
    );
    expect(afterLunch).toEqual({ elapsedMinutes: 45, exceeded: false });

    // Tue 14:29 BRT -> 719 business min (< 720 = 12h)
    const justBefore12h = evaluateBusinessMinutesThreshold(
      KM60_HOURS,
      [],
      createdAt,
      new Date("2026-12-08T17:29:00.000Z"),
      12 * 60,
    );
    expect(justBefore12h).toEqual({ elapsedMinutes: 719, exceeded: false });

    // Tue 14:30 BRT -> 720 business min (== 12h)
    const at12h = evaluateBusinessMinutesThreshold(
      KM60_HOURS,
      [],
      createdAt,
      new Date("2026-12-08T17:30:00.000Z"),
      12 * 60,
    );
    expect(at12h).toEqual({ elapsedMinutes: 720, exceeded: true });
  });

  it("AC-1: business-minute cutoff respects full-day holiday closure", () => {
    const closures: ClosureOverride[] = [
      { date: "2026-12-08", opens: null, closes: null, reason: "Feriado" },
    ];
    const createdAt = new Date("2026-12-07T14:30:00.000Z"); // Mon 11:30 BRT (420 min left on Mon)
    // Tue is closed all day -> Wed 08:00 BRT still only 420 business min
    const wedMorning = evaluateBusinessMinutesThreshold(
      KM60_HOURS,
      closures,
      createdAt,
      new Date("2026-12-09T11:00:00.000Z"),
      12 * 60,
    );
    expect(wedMorning).toEqual({ elapsedMinutes: 420, exceeded: false });
  });

  it("AC-4: isPickupHoldExpired and isOrderPaidForLifecycle enforce safety invariants", () => {
    const readyAt = new Date("2026-12-07T12:00:00.000Z");
    expect(
      isPickupHoldExpired(readyAt, new Date("2026-12-09T11:59:59.000Z"), 48),
    ).toBe(false);
    expect(
      isPickupHoldExpired(readyAt, new Date("2026-12-09T12:00:00.000Z"), 48),
    ).toBe(true);

    // Unpaid pay_at_store -> not paid
    expect(
      isOrderPaidForLifecycle({
        paymentMode: "pay_at_store",
        paidAt: null,
        storePaymentRecordedAt: null,
      }),
    ).toBe(false);

    // Paid online or paid at store -> paid (never auto-cancelled)
    expect(
      isOrderPaidForLifecycle({
        paymentMode: "online",
        paidAt: new Date("2026-12-07T11:00:00.000Z"),
        storePaymentRecordedAt: null,
      }),
    ).toBe(true);
    expect(
      isOrderPaidForLifecycle({
        paymentMode: "pay_at_store",
        paidAt: null,
        storePaymentRecordedAt: new Date("2026-12-07T11:00:00.000Z"),
      }),
    ).toBe(true);
  });
});
