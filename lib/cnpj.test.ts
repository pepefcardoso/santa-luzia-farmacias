import { describe, expect, it } from "vitest";
import { isValidCnpj, normalizeCnpj } from "./cnpj";

describe("F2-08 AC-8: numeric and alphanumeric CNPJ validation", () => {
  it("accepts valid numeric CNPJs (formatted and unformatted)", () => {
    expect(isValidCnpj("11.222.333/0001-81")).toBe(true);
    expect(isValidCnpj("11222333000181")).toBe(true);
    expect(isValidCnpj("00.000.000/0001-91")).toBe(true);
    expect(normalizeCnpj("11.222.333/0001-81")).toBe("11222333000181");
  });

  it("accepts valid Receita Federal alphanumeric CNPJ (IN RFB 2.229/2024)", () => {
    // Official Receita Federal published example: 12.ABC.345/01DE-35
    expect(isValidCnpj("12.ABC.345/01DE-35")).toBe(true);
    expect(isValidCnpj("12abc34501de35")).toBe(true);
  });

  it("rejects invalid check digits, repeated digits, and malformed strings", () => {
    expect(isValidCnpj("11.222.333/0001-82")).toBe(false);
    expect(isValidCnpj("12.ABC.345/01DE-36")).toBe(false);
    expect(isValidCnpj("00.000.000/0000-00")).toBe(false);
    expect(isValidCnpj("11.111.111/1111-11")).toBe(false);
    expect(isValidCnpj("123")).toBe(false);
    expect(isValidCnpj("")).toBe(false);
    expect(isValidCnpj(null)).toBe(false);
  });
});
