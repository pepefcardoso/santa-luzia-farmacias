import { describe, expect, it } from "vitest";
import {
  APP_LOCALE,
  APP_TIMEZONE,
  createFixedClock,
  formatDateBr,
  formatDateTimeBr,
  toIsoUtc,
} from "./time";

describe("lib/time", () => {
  it("uses America/Sao_Paulo and pt-BR defaults", () => {
    expect(APP_TIMEZONE).toBe("America/Sao_Paulo");
    expect(APP_LOCALE).toBe("pt-BR");
  });

  it("formats UTC dates in America/Sao_Paulo timezone", () => {
    const clock = createFixedClock("2026-07-15T01:30:00.000Z");
    const now = clock.now();

    // 01:30 UTC in July is 22:30 previous day in America/Sao_Paulo (UTC-3)
    expect(toIsoUtc(now)).toBe("2026-07-15T01:30:00.000Z");
    expect(formatDateBr(now)).toBe("14/07/2026");
    expect(formatDateTimeBr(now)).toBe("14/07/2026, 22:30");
  });

  it("rejects invalid ISO timestamps in createFixedClock", () => {
    expect(() => createFixedClock("not-a-date")).toThrow(RangeError);
  });
});
