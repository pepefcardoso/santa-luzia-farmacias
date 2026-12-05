import { describe, expect, it } from "vitest";
import {
  getProviderCredentialsStatus,
  hasProviderCredentials,
  parseFakePaymentEnv,
} from "./env";
import { resolveProviderByName } from "./providers/registry";

describe("F3b-01 payment provider env & registry guards", () => {
  it("validates credentials lazily per provider without exposing values", () => {
    const emptyEnv = { NODE_ENV: "development" };
    expect(getProviderCredentialsStatus(emptyEnv)).toEqual({
      pagbank: false,
      cielo: false,
      fake: true,
      isProduction: false,
    });

    const pagbankOnly = {
      NODE_ENV: "production",
      PAGBANK_API_TOKEN: "pb_token_1234567890",
      PAGBANK_WEBHOOK_SECRET: "pb_webhook_secret_1234567890",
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
