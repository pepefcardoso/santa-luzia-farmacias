import { describe, expect, it } from "vitest";
import {
  canTransitionFiscalStatus,
  computeNfeCheckDigit,
  formatCpf,
  formatNfeAccessKey,
  formatTrierLaunchText,
  getPreviousFiscalStatus,
  isValidCpf,
  isValidNfeAccessKey,
  normalizeCpf,
} from "./fiscal";

/**
 * Generates a synthetically valid CPF from 9 base digits (strictly for tests).
 */
function makeSyntheticCpf(base9: string): string {
  let s1 = 0;
  for (let i = 0; i < 9; i++) {
    s1 += Number(base9[i]) * (10 - i);
  }
  const r1 = (s1 * 10) % 11;
  const d1 = r1 === 10 ? 0 : r1;

  let s2 = 0;
  for (let i = 0; i < 9; i++) {
    s2 += Number(base9[i]) * (11 - i);
  }
  s2 += d1 * 2;
  const r2 = (s2 * 10) % 11;
  const d2 = r2 === 10 ? 0 : r2;

  return `${base9}${d1}${d2}`;
}

/**
 * Generates a synthetically valid 44-digit NF-e access key (strictly for tests).
 */
function makeSyntheticNfeKey(first43: string): string {
  const dv = computeNfeCheckDigit(first43);
  return `${first43}${dv}`;
}

describe("F3a-05 unit tests: CPF, NF-e access key (AC-4), fiscal transitions (AC-5), and Trier Copy All (AC-6)", () => {
  describe("AC-9: CPF validation and formatting", () => {
    it("accepts synthetically valid CPFs with or without punctuation", () => {
      const synthetic1 = makeSyntheticCpf("123456789");
      const synthetic2 = makeSyntheticCpf("987654321");

      expect(isValidCpf(synthetic1)).toBe(true);
      expect(isValidCpf(formatCpf(synthetic1))).toBe(true);
      expect(isValidCpf(synthetic2)).toBe(true);
      expect(normalizeCpf(formatCpf(synthetic1))).toBe(synthetic1);
    });

    it("rejects invalid CPFs (bad check digits, repeated digits, wrong length)", () => {
      const valid = makeSyntheticCpf("123456789");
      const badLastDigit = `${valid.slice(0, 10)}${(Number(valid[10]) + 1) % 10}`;

      expect(isValidCpf(badLastDigit)).toBe(false);
      expect(isValidCpf("00000000000")).toBe(false);
      expect(isValidCpf("11111111111")).toBe(false);
      expect(isValidCpf("999.999.999-99")).toBe(false);
      expect(isValidCpf("12345")).toBe(false);
      expect(isValidCpf("")).toBe(false);
      expect(isValidCpf("abc.def.ghi-jk")).toBe(false);
    });
  });

  describe("AC-4: NF-e 44-digit access key validation", () => {
    const base43 = "4226120000000000019155001000000123100000123";

    it("AC-4: accepts valid 44-digit NF-e key (raw or spaced)", () => {
      const validKey = makeSyntheticNfeKey(base43);
      expect(validKey).toHaveLength(44);
      expect(isValidNfeAccessKey(validKey)).toBe(true);
      expect(isValidNfeAccessKey(formatNfeAccessKey(validKey))).toBe(true);
    });

    it("AC-4: rejects NF-e key with invalid check digit or wrong length", () => {
      const validKey = makeSyntheticNfeKey(base43);
      const wrongDv = (Number(validKey[43]) + 1) % 10;
      const invalidKey = `${base43}${wrongDv}`;

      expect(isValidNfeAccessKey(invalidKey)).toBe(false);
      expect(isValidNfeAccessKey(base43)).toBe(false);
      expect(isValidNfeAccessKey(`${validKey}0`)).toBe(false);
      expect(isValidNfeAccessKey("")).toBe(false);
    });
  });

  describe("AC-5: Fiscal status transition order", () => {
    it("AC-5: enforces ordered transitions not_entered -> entered -> invoiced and step-back reverts", () => {
      expect(canTransitionFiscalStatus("not_entered", "entered")).toBe(true);
      expect(canTransitionFiscalStatus("not_entered", "invoiced")).toBe(false);
      expect(canTransitionFiscalStatus("entered", "invoiced")).toBe(true);
      expect(canTransitionFiscalStatus("entered", "not_entered")).toBe(true);
      expect(canTransitionFiscalStatus("invoiced", "entered")).toBe(true);
      expect(canTransitionFiscalStatus("invoiced", "not_entered")).toBe(false);

      expect(getPreviousFiscalStatus("not_entered")).toBeNull();
      expect(getPreviousFiscalStatus("entered")).toBe("not_entered");
      expect(getPreviousFiscalStatus("invoiced")).toBe("entered");
    });
  });

  describe("AC-6: Trier 'Copiar tudo' plain-text formatting", () => {
    it("AC-6: includes only current post-revision quantities (> 0), excludes removed items, and never leaks raw CPF", () => {
      const text = formatTrierLaunchText({
        number: "SL-000042",
        createdAt: "2026-12-04T20:15:00.000Z",
        unitName: "Santa Luzia — KM 60",
        fulfillmentType: "pickup",
        paymentMode: "pay_at_store",
        storePaymentMethod: "pix",
        storePaymentAmountCents: 4990,
        contactName: "Maria Teste",
        contactPhone: "(48) 99999-1234",
        deliveryAddress: null,
        hasInvoiceCpf: true,
        subtotalCents: 4990,
        discountCents: 0,
        shippingCents: 0,
        totalCents: 4990,
        items: [
          {
            trierCodeSnapshot: "TR-100",
            eanSnapshot: "7891234567890",
            nameSnapshot: "Protetor Solar FPS 50",
            quantity: 2,
            unitPriceCents: 2495,
            lineTotalCents: 4990,
          },
          {
            trierCodeSnapshot: "TR-200",
            eanSnapshot: "7899876543210",
            nameSnapshot: "Item Removido na Revisão",
            quantity: 0,
            unitPriceCents: 1500,
            lineTotalCents: 0,
          },
        ],
      });

      expect(text).toContain("PEDIDO: SL-000042");
      expect(text).toContain("UNIDADE: Santa Luzia — KM 60");
      expect(text).toContain("CLIENTE: Maria Teste");
      expect(text).toContain("TELEFONE: (48) 99999-1234");
      expect(text).toContain("CPF NA NOTA: Solicitado (revelar no painel)");
      expect(text).toContain("TRIER: TR-100");
      expect(text).toContain("EAN: 7891234567890");
      expect(text).toContain("Protetor Solar FPS 50");
      expect(text).toContain("Qtd: 2");
      expect(text).not.toContain("Item Removido na Revisão");
      expect(text).toContain("TOTAL:");
      expect(text).toContain("49,90");
    });
  });
});
