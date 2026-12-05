import "server-only";
import { z } from "zod";
import { getEnv, parseRequiredEnv } from "@/lib/env";
import type {
  PaymentProviderName,
  ProviderCredentialsStatusDto,
} from "./dto";

export const pagbankEnvSchema = z.object({
  PAGBANK_API_TOKEN: z.string().min(10),
  PAGBANK_WEBHOOK_SECRET: z.string().min(16),
  PAGBANK_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
});

export type PagBankEnv = z.infer<typeof pagbankEnvSchema>;

export const cieloEnvSchema = z.object({
  CIELO_MERCHANT_ID: z.string().min(8),
  CIELO_MERCHANT_KEY: z.string().min(16),
  CIELO_WEBHOOK_SECRET: z.string().min(16),
  CIELO_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
});

export type CieloEnv = z.infer<typeof cieloEnvSchema>;

export const fakePaymentEnvSchema = z.object({
  FAKE_PAYMENT_WEBHOOK_SECRET: z
    .string()
    .min(16)
    .default("dev-fake-payment-webhook-secret-do-not-use-in-prod"),
});

export type FakePaymentEnv = z.infer<typeof fakePaymentEnvSchema>;

export function isProductionRuntime(
  source?: Record<string, string | undefined>,
): boolean {
  if (source) {
    return source.NODE_ENV === "production";
  }
  return getEnv().NODE_ENV === "production";
}

export function parsePagBankEnv(
  source?: Record<string, string | undefined>,
): PagBankEnv {
  return parseRequiredEnv(pagbankEnvSchema, source);
}

export function parseCieloEnv(
  source?: Record<string, string | undefined>,
): CieloEnv {
  return parseRequiredEnv(cieloEnvSchema, source);
}

export function parseFakePaymentEnv(
  source?: Record<string, string | undefined>,
): FakePaymentEnv {
  if (isProductionRuntime(source)) {
    throw new Error("Fake payment provider is forbidden in production.");
  }
  return parseRequiredEnv(fakePaymentEnvSchema, source);
}

/**
 * Checks whether a provider has valid credentials configured in env WITHOUT exposing any values.
 */
export function hasProviderCredentials(
  provider: PaymentProviderName,
  source?: Record<string, string | undefined>,
): boolean {
  if (provider === "fake") {
    return !isProductionRuntime(source);
  }
  try {
    if (provider === "pagbank") {
      parsePagBankEnv(source);
      return true;
    }
    if (provider === "cielo") {
      parseCieloEnv(source);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function getProviderCredentialsStatus(
  source?: Record<string, string | undefined>,
): ProviderCredentialsStatusDto {
  const prod = isProductionRuntime(source);
  return {
    pagbank: hasProviderCredentials("pagbank", source),
    cielo: hasProviderCredentials("cielo", source),
    fake: !prod,
    isProduction: prod,
  };
}
