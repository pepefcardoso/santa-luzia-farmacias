import { describe, expect, it } from "vitest";
import {
  CARD_DECLINED_GENERIC_MESSAGE,
  computeInstallments,
  isValidInstallmentCount,
  startCardPaymentInputSchema,
} from "./dto";

describe("F3c-01 AC-1 & AC-5: computeInstallments and strict card input parsing", () => {
  it("AC-1: computeInstallments(10000, 3, 2000) distributes cents exactly with remainder on last installment", () => {
    const options = computeInstallments(10_000, 3, 2_000);

    expect(options.map((o) => o.count)).toEqual([1, 2, 3]);
    expect(options[0]?.amountsCents).toEqual([10_000]);
    expect(options[1]?.amountsCents).toEqual([5_000, 5_000]);
    expect(options[2]?.amountsCents).toEqual([3_333, 3_333, 3_334]);
    expect(options[2]?.baseInstallmentCents).toBe(3_333);
    expect(options[2]?.lastInstallmentCents).toBe(3_334);
    expect(options[2]?.totalCents).toBe(10_000);
  });

  it("AC-1: hides installment options whose per-installment value is below minInstallmentCents", () => {
    // R$ 50,00 with min R$ 20,00 -> 1x5000, 2x2500; 3x1666 is below 2000 so omitted
    const options50 = computeInstallments(5_000, 3, 2_000);
    expect(options50.map((o) => o.count)).toEqual([1, 2]);
    expect(options50[1]?.amountsCents).toEqual([2_500, 2_500]);

    // R$ 35,00 with min R$ 20,00 -> only 1x3500 (2x1750 < 2000)
    const options35 = computeInstallments(3_500, 6, 2_000);
    expect(options35.map((o) => o.count)).toEqual([1]);

    // R$ 15,00 with min R$ 20,00 -> 1x (à vista) still available, 2x+ hidden
    const options15 = computeInstallments(1_500, 3, 2_000);
    expect(options15.map((o) => o.count)).toEqual([1]);
    expect(options15[0]?.amountsCents).toEqual([1_500]);
  });

  it("AC-1: property check — sum of amountsCents equals totalCents for diverse totals and limits", () => {
    const totals = [1, 99, 100, 1_999, 2_000, 3_333, 4_990, 9_999, 10_000, 10_001, 25_007, 99_999];
    const maxList = [1, 2, 3, 6, 12];
    const minList = [0, 500, 1_000, 2_000, 5_000];

    for (const total of totals) {
      for (const maxInst of maxList) {
        for (const minInst of minList) {
          const opts = computeInstallments(total, maxInst, minInst);
          expect(opts.length).toBeGreaterThanOrEqual(1);
          expect(opts[0]?.count).toBe(1);

          for (const opt of opts) {
            expect(opt.amountsCents).toHaveLength(opt.count);
            const sum = opt.amountsCents.reduce((a, b) => a + b, 0);
            expect(sum).toBe(total);
            expect(opt.totalCents).toBe(total);
            if (opt.count > 1) {
              expect(opt.baseInstallmentCents).toBeGreaterThanOrEqual(minInst);
            }
            expect(opt.lastInstallmentCents).toBeGreaterThanOrEqual(
              opt.baseInstallmentCents,
            );
          }
        }
      }
    }
  });

  it("AC-1: returns empty array for invalid inputs (non-positive total, floats, invalid limits)", () => {
    expect(computeInstallments(0, 3, 2_000)).toEqual([]);
    expect(computeInstallments(-100, 3, 2_000)).toEqual([]);
    expect(computeInstallments(100.5, 3, 2_000)).toEqual([]);
    expect(computeInstallments(10_000, 0, 2_000)).toEqual([]);
    expect(computeInstallments(10_000, 3, -1)).toEqual([]);
  });

  it("AC-5: isValidInstallmentCount and strict schema reject invalid installments and extra card/total fields", () => {
    expect(isValidInstallmentCount(10_000, 3, 3, 2_000)).toBe(true);
    expect(isValidInstallmentCount(10_000, 4, 3, 2_000)).toBe(false);
    expect(isValidInstallmentCount(3_000, 2, 3, 2_000)).toBe(false);
    expect(isValidInstallmentCount(10_000, 0, 3, 2_000)).toBe(false);

    const valid = startCardPaymentInputSchema.safeParse({
      orderId: "00000000-0000-4000-8000-000000000001",
      token: "tok_fake_approve_12345678",
      installments: 2,
      attemptId: "00000000-0000-4000-8000-000000000099",
    });
    expect(valid.success).toBe(true);

    // Rejects tampered total or raw card fields via .strict()
    for (const badExtra of [
      { amountCents: 100 },
      { totalCents: 100 },
      { pan: "4111111111111111" },
      { cvv: "123" },
      { holderName: "Teste" },
    ]) {
      const bad = startCardPaymentInputSchema.safeParse({
        orderId: "00000000-0000-4000-8000-000000000001",
        token: "tok_fake_approve_12345678",
        installments: 1,
        ...badExtra,
      });
      expect(bad.success).toBe(false);
    }

    expect(CARD_DECLINED_GENERIC_MESSAGE).toBe(
      "Pagamento não autorizado. Confira os dados ou use outro cartão",
    );
  });
});
