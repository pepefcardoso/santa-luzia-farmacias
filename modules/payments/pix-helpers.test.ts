import { describe, expect, it } from "vitest";
import { isFakeProviderAllowed, parseFakePaymentEnv } from "./env";
import {
  computeEffectivePixExpiresAt,
  computeRemainingSeconds,
  formatCountdown,
} from "./pix-helpers";

describe("F3b-02: Pix countdown & effective expiration helpers (unit)", () => {
  it("computeEffectivePixExpiresAt returns min(pixExpiresAt, orderExpiresAt)", () => {
    const pix = new Date("2026-12-05T12:30:00.000Z");
    const orderLater = new Date("2026-12-05T14:00:00.000Z");
    const orderEarlier = new Date("2026-12-05T12:10:00.000Z");

    expect(computeEffectivePixExpiresAt(pix, orderLater).toISOString()).toBe(
      "2026-12-05T12:30:00.000Z",
    );
    expect(computeEffectivePixExpiresAt(pix, orderEarlier).toISOString()).toBe(
      "2026-12-05T12:10:00.000Z",
    );
    expect(computeEffectivePixExpiresAt(pix, null).toISOString()).toBe(
      "2026-12-05T12:30:00.000Z",
    );
  });

  it("computeRemainingSeconds clamps at 0 when expired and floors whole seconds", () => {
    const now = new Date("2026-12-05T12:00:00.000Z");
    expect(
      computeRemainingSeconds(new Date("2026-12-05T12:05:30.900Z"), now),
    ).toBe(330);
    expect(
      computeRemainingSeconds(new Date("2026-12-05T11:59:59.000Z"), now),
    ).toBe(0);
    expect(computeRemainingSeconds(now, now)).toBe(0);
  });

  it("formatCountdown formats MM:SS and H:MM:SS cleanly", () => {
    expect(formatCountdown(0)).toBe("00:00");
    expect(formatCountdown(-10)).toBe("00:00");
    expect(formatCountdown(5)).toBe("00:05");
    expect(formatCountdown(65)).toBe("01:05");
    expect(formatCountdown(900)).toBe("15:00");
    expect(formatCountdown(3661)).toBe("1:01:01");
  });

  it("F3b-02 AC-7: fake provider is strictly rejected in production (even if flag set with non-loopback URL)", () => {
    expect(isFakeProviderAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(() => parseFakePaymentEnv({ NODE_ENV: "production" })).toThrow();
    expect(
      isFakeProviderAllowed({
        NODE_ENV: "production",
        FAKE_PAYMENT_ALLOW_LOCAL_E2E: "true",
        NEXT_PUBLIC_APP_URL: "https://santaluziafarmacias.com.br",
      }),
    ).toBe(false);
    expect(
      isFakeProviderAllowed({
        NODE_ENV: "production",
        FAKE_PAYMENT_ALLOW_LOCAL_E2E: "true",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000",
      }),
    ).toBe(true);
    expect(isFakeProviderAllowed({ NODE_ENV: "development" })).toBe(true);
  });
});
