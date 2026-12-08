import { describe, expect, it } from "vitest";
import { cents } from "@/lib/money";
import { feeForDistance, validateDeliveryFeeBands } from "./pricing";

describe("F3d-01 AC-1: validateDeliveryFeeBands", () => {
  it("accepts strictly increasing bands covering maxDistanceM", () => {
    const res = validateDeliveryFeeBands(
      [
        { maxDistanceM: 2000, feeCents: 500, sort: 0 },
        { maxDistanceM: 5000, feeCents: 1000, sort: 1 },
        { maxDistanceM: 8000, feeCents: 1500, sort: 2 },
      ],
      8000,
    );
    expect(res).toEqual({ valid: true });
  });

  it("accepts empty bands when maxDistanceM is 0 (inert config)", () => {
    expect(validateDeliveryFeeBands([], 0)).toEqual({ valid: true });
  });

  it("rejects overlapping bands (equal maxDistanceM)", () => {
    const res = validateDeliveryFeeBands(
      [
        { maxDistanceM: 3000, feeCents: 500 },
        { maxDistanceM: 3000, feeCents: 800 },
        { maxDistanceM: 5000, feeCents: 1000 },
      ],
      5000,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/sobreposta/i);
  });

  it("rejects decreasing bands", () => {
    const res = validateDeliveryFeeBands(
      [
        { maxDistanceM: 4000, feeCents: 700 },
        { maxDistanceM: 2000, feeCents: 500 },
        { maxDistanceM: 5000, feeCents: 1000 },
      ],
      5000,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/estritamente crescentes/i);
  });

  it("rejects gap when last band does not reach maxDistanceM", () => {
    const res = validateDeliveryFeeBands(
      [
        { maxDistanceM: 2000, feeCents: 500 },
        { maxDistanceM: 4000, feeCents: 800 },
      ],
      5000,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/lacuna/i);
  });

  it("rejects empty bands when maxDistanceM > 0 (gap)", () => {
    const res = validateDeliveryFeeBands([], 5000);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/ao menos uma faixa/i);
  });

  it("rejects band exceeding configured maxDistanceM", () => {
    const res = validateDeliveryFeeBands(
      [
        { maxDistanceM: 2000, feeCents: 500 },
        { maxDistanceM: 6000, feeCents: 1200 },
      ],
      5000,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/ultrapassa/i);
  });

  it("rejects bands when maxDistanceM is 0", () => {
    const res = validateDeliveryFeeBands(
      [{ maxDistanceM: 2000, feeCents: 500 }],
      0,
    );
    expect(res.valid).toBe(false);
  });

  it("rejects duplicate sort indices", () => {
    const res = validateDeliveryFeeBands(
      [
        { maxDistanceM: 2000, feeCents: 500, sort: 0 },
        { maxDistanceM: 5000, feeCents: 1000, sort: 0 },
      ],
      5000,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/ordem duplicada/i);
  });
});

describe("F3d-01 AC-2: feeForDistance", () => {
  const bands = [
    { maxDistanceM: 2000, feeCents: 500, sort: 0 },
    { maxDistanceM: 5000, feeCents: 1000, sort: 1 },
    { maxDistanceM: 8000, feeCents: 1500, sort: 2 },
  ] as const;

  const baseSettings = {
    maxDistanceM: 8000,
    minFeeCents: 700,
    freeAboveCents: 15000,
  };

  const cases = [
    {
      name: "exact upper bound of first band is inclusive and respects minFeeCents (700 > 500)",
      distanceM: 2000,
      subtotalCents: 5000,
      settings: baseSettings,
      expected: {
        eligible: true,
        feeCents: cents(700),
        freeDelivery: false,
        matchedBandMaxDistanceM: 2000,
      },
    },
    {
      name: "1 m above first band falls into second band (1000 > minFeeCents 700)",
      distanceM: 2001,
      subtotalCents: 5000,
      settings: baseSettings,
      expected: {
        eligible: true,
        feeCents: cents(1000),
        freeDelivery: false,
        matchedBandMaxDistanceM: 5000,
      },
    },
    {
      name: "exact maxDistanceM is eligible",
      distanceM: 8000,
      subtotalCents: 5000,
      settings: baseSettings,
      expected: {
        eligible: true,
        feeCents: cents(1500),
        freeDelivery: false,
        matchedBandMaxDistanceM: 8000,
      },
    },
    {
      name: "1 m above maxDistanceM is ineligible (OUT_OF_RANGE)",
      distanceM: 8001,
      subtotalCents: 50000,
      settings: baseSettings,
      expected: {
        eligible: false,
        reason: "OUT_OF_RANGE",
      },
    },
    {
      name: "subtotal = freeAboveCents - 1 still pays fee",
      distanceM: 5000,
      subtotalCents: 14999,
      settings: baseSettings,
      expected: {
        eligible: true,
        feeCents: cents(1000),
        freeDelivery: false,
        matchedBandMaxDistanceM: 5000,
      },
    },
    {
      name: "subtotal = freeAboveCents gets free delivery (0 cents, overrides minFeeCents)",
      distanceM: 2000,
      subtotalCents: 15000,
      settings: baseSettings,
      expected: {
        eligible: true,
        feeCents: cents(0),
        freeDelivery: true,
        matchedBandMaxDistanceM: 2000,
      },
    },
    {
      name: "subtotal = freeAboveCents + 1 gets free delivery",
      distanceM: 8000,
      subtotalCents: 15001,
      settings: baseSettings,
      expected: {
        eligible: true,
        feeCents: cents(0),
        freeDelivery: true,
        matchedBandMaxDistanceM: 8000,
      },
    },
    {
      name: "freeAboveCents = null never grants free delivery",
      distanceM: 5000,
      subtotalCents: 999999,
      settings: { ...baseSettings, freeAboveCents: null },
      expected: {
        eligible: true,
        feeCents: cents(1000),
        freeDelivery: false,
        matchedBandMaxDistanceM: 5000,
      },
    },
    {
      name: "minFeeCents greater than band fee enforces floor",
      distanceM: 1000,
      subtotalCents: 3000,
      settings: { maxDistanceM: 8000, minFeeCents: 900, freeAboveCents: null },
      expected: {
        eligible: true,
        feeCents: cents(900),
        freeDelivery: false,
        matchedBandMaxDistanceM: 2000,
      },
    },
    {
      name: "negative distance is ineligible (INVALID_DISTANCE)",
      distanceM: -1,
      subtotalCents: 5000,
      settings: baseSettings,
      expected: {
        eligible: false,
        reason: "INVALID_DISTANCE",
      },
    },
    {
      name: "non-integer distance is ineligible (INVALID_DISTANCE)",
      distanceM: 1500.5,
      subtotalCents: 5000,
      settings: baseSettings,
      expected: {
        eligible: false,
        reason: "INVALID_DISTANCE",
      },
    },
    {
      name: "maxDistanceM = 0 is ineligible (OUT_OF_RANGE)",
      distanceM: 500,
      subtotalCents: 5000,
      settings: { maxDistanceM: 0, minFeeCents: 0, freeAboveCents: null },
      expected: {
        eligible: false,
        reason: "OUT_OF_RANGE",
      },
    },
  ] as const;

  for (const tc of cases) {
    it(tc.name, () => {
      expect(
        feeForDistance(bands, tc.distanceM, tc.subtotalCents, tc.settings),
      ).toEqual(tc.expected);
    });
  }

  it("returns NO_BAND_COVERING_DISTANCE when bands do not cover distanceM", () => {
    const partialBands = [{ maxDistanceM: 2000, feeCents: 500 }];
    expect(
      feeForDistance(partialBands, 3000, 5000, {
        maxDistanceM: 5000,
        minFeeCents: 0,
        freeAboveCents: null,
      }),
    ).toEqual({
      eligible: false,
      reason: "NO_BAND_COVERING_DISTANCE",
    });
  });
});
