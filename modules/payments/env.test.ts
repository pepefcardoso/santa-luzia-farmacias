import { describe, expect, it } from "vitest";
import {
  getProviderCredentialsStatus,
  hasProviderCredentials,
  parseFakePaymentEnv,
  parsePagBankEnv,
} from "./env";
import { resolveProviderByName } from "./providers/registry";

describe("F3b-01 / F3b-03 payment provider env & registry guards", () => {
  it("AC-7: validates credentials lazily per provider without exposing values or blocking startup when disabled", () => {
    const emptyEnv = { NODE_ENV: "development" };
    expect(getProviderCredentialsStatus(emptyEnv)).toEqual({
      pagbank: false,
      cielo: false,
      fake: true,
      isProduction: false,
    });

    // Disabled PagBank without credentials does not prevent resolving fake in dev
    const fakeRes = resolveProviderByName("fake", { env: emptyEnv });
    expect(fakeRes.ok).toBe(true);

    const pagbankOnly = {
      NODE_ENV: "production",
      PAGBANK_ENV: "production",
      PAGBANK_BASE_URL: "https://api.pagseguro.com",
      PAGBANK_TOKEN: "pb_token_1234567890",
      NEXT_PUBLIC_APP_URL: "https://santaluziafarmacias.com.br",
    };
    expect(getProviderCredentialsStatus(pagbankOnly)).toEqual({
      pagbank: true,
      cielo: false,
      fake: false,
      isProduction: true,
    });
    expect(hasProviderCredentials("pagbank", pagbankOnly)).toBe(true);
    expect(hasProviderCredentials("cielo", pagbankOnly)).toBe(false);
    expect(hasProviderCredentials("fake", pagbankOnly)).toBe(false);

    const resolvedPagBank = resolveProviderByName("pagbank", {
      env: pagbankOnly,
    });
    expect(resolvedPagBank.ok).toBe(true);
    if (resolvedPagBank.ok) {
      expect(resolvedPagBank.value.name).toBe("pagbank");
    }
  });

  it("F3b-03: enforces https and prevents sandbox/production host mismatch on PAGBANK_BASE_URL", () => {
    expect(() =>
      parsePagBankEnv({
        PAGBANK_ENV: "sandbox",
        PAGBANK_BASE_URL: "http://sandbox.api.pagseguro.com",
        PAGBANK_TOKEN: "pb_token_1234567890",
      }),
    ).toThrow(/PAGBANK_BASE_URL/);

    expect(() =>
      parsePagBankEnv({
        PAGBANK_ENV: "production",
        PAGBANK_BASE_URL: "https://sandbox.api.pagseguro.com",
        PAGBANK_TOKEN: "pb_token_1234567890",
      }),
    ).toThrow(/PAGBANK_BASE_URL/);

    expect(() =>
      parsePagBankEnv({
        PAGBANK_ENV: "sandbox",
        PAGBANK_BASE_URL: "https://api.pagseguro.com",
        PAGBANK_TOKEN: "pb_token_1234567890",
      }),
    ).toThrow(/PAGBANK_BASE_URL/);

    const validSandbox = parsePagBankEnv({
      PAGBANK_ENV: "sandbox",
      PAGBANK_BASE_URL: "https://sandbox.api.pagseguro.com",
      PAGBANK_TOKEN: "pb_token_1234567890",
    });
    expect(validSandbox.PAGBANK_ENV).toBe("sandbox");
    expect(validSandbox.PAGBANK_BASE_URL).toBe(
      "https://sandbox.api.pagseguro.com",
    );
  });

  it("forbids fake provider in production", () => {
    const prodEnv = { NODE_ENV: "production" };
    expect(() => parseFakePaymentEnv(prodEnv)).toThrow(/production/i);

    const resolved = resolveProviderByName("fake", { env: prodEnv });
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.error.code).toBe("ProviderNotSupported");
    }
  });
});
