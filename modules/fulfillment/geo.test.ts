import { describe, expect, it } from "vitest";
import {
  approximateDistanceM,
  buildCanonicalAddressString,
  hashNormalizedAddress,
  hashRouteKey,
  haversineDistanceM,
  normalizeAddressPart,
  normalizeCep,
} from "./geo";

describe("F3d-02: pure geo, CEP, and address normalization/hashing", () => {
  it("validates and normalizes Brazilian CEP formats", () => {
    expect(normalizeCep("88700-001")).toBe("88700001");
    expect(normalizeCep(" 88.700-001 ")).toBe("88700001");
    expect(normalizeCep("88700001")).toBe("88700001");

    expect(normalizeCep("")).toBeNull();
    expect(normalizeCep("1234567")).toBeNull();
    expect(normalizeCep("123456789")).toBeNull();
    expect(normalizeCep("00000-000")).toBeNull();
    expect(normalizeCep("ABCDEFGH")).toBeNull();
  });

  it("normalizes accents, case, punctuation, and extra spaces deterministically", () => {
    expect(normalizeAddressPart("  Rua São João,  Nº 120! ")).toBe(
      "rua sao joao no 120",
    );
    expect(normalizeAddressPart("TUBARÃO")).toBe("tubarao");

    const base = {
      cep: "88700-001",
      street: "Rua São José",
      number: "123",
      city: "Tubarão",
      state: "SC",
    };
    const variant = {
      cep: "88700001",
      street: "  RUA   SAO   JOSE  ",
      number: " 123 ",
      city: "tubarao",
      state: "sc",
    };

    expect(buildCanonicalAddressString(base)).toBe(
      buildCanonicalAddressString(variant),
    );
    const hash1 = hashNormalizedAddress(base, "ors");
    const hash2 = hashNormalizedAddress(variant, "ors");
    expect(hash1).toBe(hash2);
    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).not.toContain("88700001");
    expect(hash1).not.toContain("sao");

    // Different provider or house number yields a distinct hash
    expect(hashNormalizedAddress(base, "google")).not.toBe(hash1);
    expect(hashNormalizedAddress({ ...base, number: "124" }, "ors")).not.toBe(
      hash1,
    );
  });

  it("hashes route keys deterministically with 6-decimal coordinate rounding", () => {
    const a = { lat: -28.4700001, lng: -49.0100002 };
    const b = { lat: -28.48, lng: -49.02 };
    const h1 = hashRouteKey(a, b, "ors");
    const h2 = hashRouteKey({ lat: -28.47, lng: -49.01 }, b, "ors");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("computes Haversine distance in integer meters", () => {
    const origin = { lat: -28.47, lng: -49.01 };
    expect(haversineDistanceM(origin, origin)).toBe(0);

    // ~0.01 deg latitude ≈ 1112 m
    const oneKmSouth = { lat: -28.48, lng: -49.01 };
    const dist = haversineDistanceM(origin, oneKmSouth);
    expect(Number.isInteger(dist)).toBe(true);
    expect(dist).toBeGreaterThanOrEqual(1105);
    expect(dist).toBeLessThanOrEqual(1120);
  });

  it("computes approximated distance as Math.round(haversine * 1.4) + approxMarginM", () => {
    const origin = { lat: -28.47, lng: -49.01 };
    const dest = { lat: -28.48, lng: -49.01 };
    const straight = haversineDistanceM(origin, dest);
    expect(approximateDistanceM(origin, dest, 500)).toBe(
      Math.round(straight * 1.4) + 500,
    );
    expect(approximateDistanceM(origin, dest, 0)).toBe(
      Math.round(straight * 1.4),
    );
    expect(approximateDistanceM(origin, dest, -100)).toBe(
      Math.round(straight * 1.4),
    );
  });
});
