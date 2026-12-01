import { describe, expect, it } from "vitest";
import {
  InvalidMoneyError,
  addCents,
  cents,
  formatBrl,
  multiplyCents,
  subtractCents,
  sumCents,
} from "./money";

describe("lib/money", () => {
  it("adds, subtracts, and sums integer cent values accurately", () => {
    expect(addCents(cents(1050), cents(299))).toBe(1349);
    expect(subtractCents(cents(1050), cents(299))).toBe(751);
    expect(sumCents([cents(100), cents(250), cents(650)])).toBe(1000);
    expect(sumCents([])).toBe(0);
  });

  it("multiplies with half-away-from-zero rounding", () => {
    expect(multiplyCents(cents(100), 3)).toBe(300);
    expect(multiplyCents(cents(101), 0.5)).toBe(51);
    expect(multiplyCents(cents(100), 0.15)).toBe(15);
    expect(multiplyCents(cents(-101), 0.5)).toBe(-51);
  });

  it("formats BRL currency in pt-BR locale", () => {
    const normalize = (s: string) => s.replace(/\u00A0/g, " ");
    expect(normalize(formatBrl(cents(0)))).toBe("R$ 0,00");
    expect(normalize(formatBrl(cents(123456)))).toBe("R$ 1.234,56");
    expect(normalize(formatBrl(cents(-50)))).toBe("-R$ 0,50");
  });

  it("F0-02 AC-3: never accepts non-integer numbers (property test)", () => {
    const nonIntegers: number[] = [
      0.1,
      0.01,
      -0.5,
      1.9999,
      19.9,
      100.00001,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      -(Number.MAX_SAFE_INTEGER + 1),
    ];

    // Deterministic pseudo-random non-integer generator (200 cases)
    let seed = 42;
    for (let i = 0; i < 200; i++) {
      seed = (seed * 1664525 + 1013904223) % 2 ** 32;
      const frac = ((seed % 999) + 1) / 1000; // strictly in (0, 1)
      const intPart = (seed % 100_000) - 50_000;
      nonIntegers.push(intPart + frac);
    }

    for (const bad of nonIntegers) {
      expect(() => cents(bad)).toThrow(InvalidMoneyError);
    }
  });

  it("rejects non-finite multipliers", () => {
    expect(() => multiplyCents(cents(100), Number.NaN)).toThrow(
      InvalidMoneyError,
    );
    expect(() => multiplyCents(cents(100), Number.POSITIVE_INFINITY)).toThrow(
      InvalidMoneyError,
    );
  });
});
