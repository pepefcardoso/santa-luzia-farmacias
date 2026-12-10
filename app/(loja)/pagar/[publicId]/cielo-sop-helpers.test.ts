import { describe, expect, it, vi } from "vitest";
import {
  buildCieloSopOptions,
  CIELO_SOP_CSS_CLASSES,
  CIELO_SOP_ERROR_MESSAGES,
  CIELO_SOP_TOKEN_REFRESH_MARGIN_MS,
  extractValidCieloPaymentToken,
  isCieloSopTokenNearExpiry,
  mapCieloSopErrorToMessage,
  normalizeCieloCardNumber,
  normalizeCieloCvv,
  normalizeCieloExpiration,
  normalizeCieloHolderName,
} from "./cielo-sop-helpers";

describe("F3c-04 AC-6: Cielo SOP normalization and options mapping", () => {
  it("AC-6: normalizeCieloHolderName normalizes accents, cedilha, hyphen, apostrophe, max length, and rejects empty/non-letter inputs", () => {
    const cases: Array<[string, string | null]> = [
      ["MARIA DA SILVA", "MARIA DA SILVA"],
      ["João Conceição", "Joao Conceicao"],
      ["Márcia Gonçalves", "Marcia Goncalves"],
      ["Jean-Luc D'Ávila", "Jean Luc D Avila"],
      ["  Ana   Clara  ", "Ana Clara"],
      ["   ", null],
      ["", null],
      ["123456", null],
      ["---'''!!!", null],
      ["A".repeat(70), "A".repeat(64)],
    ];

    for (const [input, expected] of cases) {
      const actual = normalizeCieloHolderName(input);
      expect(actual).toBe(expected);
      if (actual !== null) {
        expect(actual).toMatch(/^[a-zA-Z ]{1,64}$/);
      }
    }
  });

  it("AC-6: normalizeCieloCardNumber strips spaces and hyphens and rejects invalid lengths", () => {
    const cases: Array<[string, string | null]> = [
      ["4000 0000 0000 0002", "4000000000000002"],
      ["4000-0000-0000-0002", "4000000000000002"],
      ["4000000000000", "4000000000000"], // 13 digits
      ["4000000000000000000", "4000000000000000000"], // 19 digits
      ["400000000000", null], // 12 digits (too short)
      ["40000000000000000000", null], // 20 digits (too long)
      ["abcd efgh", null],
      ["", null],
    ];

    for (const [input, expected] of cases) {
      expect(normalizeCieloCardNumber(input)).toBe(expected);
    }
  });

  it("AC-6: normalizeCieloExpiration accepts MM/YY and MM/YYYY and rejects invalid dates", () => {
    const cases: Array<[string, string | null]> = [
      ["01/30", "01/2030"],
      ["12/2030", "12/2030"],
      [" 09 / 28 ", "09/2028"],
      ["00/2030", null],
      ["13/2030", null],
      ["1/2030", null],
      ["2030/12", null],
      ["12-2030", null],
      ["", null],
    ];

    for (const [input, expected] of cases) {
      expect(normalizeCieloExpiration(input)).toBe(expected);
    }
  });

  it("AC-6: normalizeCieloCvv accepts 3 or 4 numeric digits and rejects invalid inputs", () => {
    const cases: Array<[string, string | null]> = [
      ["123", "123"],
      ["1234", "1234"],
      [" 456 ", "456"],
      ["12", null],
      ["12345", null],
      ["abc", null],
      ["", null],
    ];

    for (const [input, expected] of cases) {
      expect(normalizeCieloCvv(input)).toBe(expected);
    }
  });

  it("AC-6: buildCieloSopOptions maps exact option names/values verified from silentorderpost-1.0.min.js", () => {
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onInvalid = vi.fn();

    const opts = buildCieloSopOptions(
      {
        environment: "sandbox",
        provider: "braspag",
        accessToken: "TESTTESTTESTTEST",
      },
      { onSuccess, onError, onInvalid },
    );

    expect(opts).toEqual({
      accessToken: "TESTTESTTESTTEST",
      environment: "sandbox",
      provider: "braspag",
      language: "PT",
      cvvrequired: true,
      mod10required: true,
      enableBinQuery: false,
      enableVerifyCard: false,
      enableTokenize: false,
      onSuccess,
      onError,
      onInvalid,
    });

    // Exact CSS classes read by bpSop_getElementValue in silentorderpost-1.0.min.js
    expect(CIELO_SOP_CSS_CLASSES).toEqual({
      holderName: "bp-sop-cardholdername",
      cardNumber: "bp-sop-cardnumber",
      expirationDate: "bp-sop-cardexpirationdate",
      cvv: "bp-sop-cardcvv",
    });
  });

  it("AC-7: extractValidCieloPaymentToken accepts valid opaque tokens and rejects missing/malformed payloads", () => {
    expect(
      extractValidCieloPaymentToken({
        PaymentToken: "00000000-0000-4000-8000-000000000001",
      }),
    ).toBe("00000000-0000-4000-8000-000000000001");
    expect(extractValidCieloPaymentToken(null)).toBeNull();
    expect(extractValidCieloPaymentToken({})).toBeNull();
    expect(extractValidCieloPaymentToken({ PaymentToken: "" })).toBeNull();
    expect(extractValidCieloPaymentToken({ PaymentToken: "short" })).toBeNull();
    expect(
      extractValidCieloPaymentToken({ PaymentToken: "has space inside token" }),
    ).toBeNull();
    expect(extractValidCieloPaymentToken({ PaymentToken: 12345678 })).toBeNull();
  });

  it("AC-7: mapCieloSopErrorToMessage returns generic PT-BR messages without leaking raw script details", () => {
    const rawSecret = "INTERNAL_RAW_SCRIPT_ERROR_DETAIL_XYZ";
    const msg400 = mapCieloSopErrorToMessage({
      Code: 400,
      Response: { Message: rawSecret },
    });
    expect(msg400).toBe(CIELO_SOP_ERROR_MESSAGES.invalidCardData);
    expect(msg400).not.toContain(rawSecret);

    const msg500 = mapCieloSopErrorToMessage({ Code: 503, Text: rawSecret });
    expect(msg500).toBe(CIELO_SOP_ERROR_MESSAGES.serviceUnavailable);
    expect(msg500).not.toContain(rawSecret);

    const msgNet = mapCieloSopErrorToMessage({ Code: 0, Text: rawSecret });
    expect(msgNet).toBe(CIELO_SOP_ERROR_MESSAGES.serviceUnavailable);

    const msgOther = mapCieloSopErrorToMessage({ Code: 401, Text: rawSecret });
    expect(msgOther).toBe(CIELO_SOP_ERROR_MESSAGES.genericFailure);
    expect(msgOther).not.toContain(rawSecret);
  });

  it("REV-1: isCieloSopTokenNearExpiry enforces explicit 2-minute margin before expiry", () => {
    expect(CIELO_SOP_TOKEN_REFRESH_MARGIN_MS).toBe(2 * 60 * 1_000);

    const expiresAtIso = "2026-12-10T12:20:00.000Z";
    const expiresAtMs = Date.parse(expiresAtIso);

    // 1 ms before margin window -> still fresh
    expect(
      isCieloSopTokenNearExpiry(
        expiresAtIso,
        expiresAtMs - CIELO_SOP_TOKEN_REFRESH_MARGIN_MS - 1,
      ),
    ).toBe(false);

    // Exactly at margin boundary (18:00 of 20:00 TTL) -> needs refresh
    expect(
      isCieloSopTokenNearExpiry(
        expiresAtIso,
        expiresAtMs - CIELO_SOP_TOKEN_REFRESH_MARGIN_MS,
      ),
    ).toBe(true);

    // Past expiry -> needs refresh
    expect(isCieloSopTokenNearExpiry(expiresAtIso, expiresAtMs + 60_000)).toBe(
      true,
    );

    // Malformed ISO -> conservatively treated as expired
    expect(isCieloSopTokenNearExpiry("not-a-date", expiresAtMs)).toBe(true);

    // Absent expiry -> does not force unnecessary refresh
    expect(isCieloSopTokenNearExpiry(null, expiresAtMs)).toBe(false);
    expect(isCieloSopTokenNearExpiry(undefined, expiresAtMs)).toBe(false);
  });
});
