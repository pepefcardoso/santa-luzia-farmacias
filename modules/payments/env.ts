import "server-only";
import { z } from "zod";
import { getEnv, parseRequiredEnv } from "@/lib/env";
import type {
  PaymentProviderName,
  ProviderCredentialsStatusDto,
} from "./dto";

function isPagBankSandboxHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "sandbox.api.pagseguro.com" || host.includes("sandbox");
}

export const pagbankEnvSchema = z
  .object({
    PAGBANK_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
    PAGBANK_BASE_URL: z.url(),
    PAGBANK_TOKEN: z.string().min(10),
  })
  .superRefine((val, ctx) => {
    let parsed: URL;
    try {
      parsed = new URL(val.PAGBANK_BASE_URL);
    } catch {
      ctx.addIssue({
        code: "custom",
        path: ["PAGBANK_BASE_URL"],
        message: "PAGBANK_BASE_URL must be a valid URL.",
      });
      return;
    }

    if (parsed.protocol !== "https:") {
      ctx.addIssue({
        code: "custom",
        path: ["PAGBANK_BASE_URL"],
        message: "PAGBANK_BASE_URL must use https.",
      });
      return;
    }

    const sandboxHost = isPagBankSandboxHost(parsed.hostname);
    if (val.PAGBANK_ENV === "production" && sandboxHost) {
      ctx.addIssue({
        code: "custom",
        path: ["PAGBANK_BASE_URL"],
        message:
          "PAGBANK_BASE_URL cannot point to a sandbox host when PAGBANK_ENV=production.",
      });
    }
    if (val.PAGBANK_ENV === "sandbox" && !sandboxHost) {
      ctx.addIssue({
        code: "custom",
        path: ["PAGBANK_BASE_URL"],
        message:
          "PAGBANK_BASE_URL must point to a sandbox host when PAGBANK_ENV=sandbox.",
      });
    }
  });

export type PagBankEnv = z.infer<typeof pagbankEnvSchema>;

function isCieloSandboxHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "apisandbox.cieloecommerce.cielo.com.br" ||
    host === "apiquerysandbox.cieloecommerce.cielo.com.br" ||
    host.includes("sandbox")
  );
}

function validateCieloUrl(
  urlStr: string,
  env: "sandbox" | "production",
  field: "CIELO_API_URL" | "CIELO_QUERY_URL",
  ctx: z.RefinementCtx,
): void {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    ctx.addIssue({
      code: "custom",
      path: [field],
      message: `${field} must be a valid URL.`,
    });
    return;
  }

  if (parsed.protocol !== "https:") {
    ctx.addIssue({
      code: "custom",
      path: [field],
      message: `${field} must use https.`,
    });
    return;
  }

  const sandboxHost = isCieloSandboxHost(parsed.hostname);
  if (env === "production" && sandboxHost) {
    ctx.addIssue({
      code: "custom",
      path: [field],
      message: `${field} cannot point to a sandbox host when CIELO_ENV=production.`,
    });
  }
  if (env === "sandbox" && !sandboxHost) {
    ctx.addIssue({
      code: "custom",
      path: [field],
      message: `${field} must point to a sandbox host when CIELO_ENV=sandbox.`,
    });
  }
}

export const cieloEnvSchema = z
  .object({
    CIELO_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
    CIELO_MERCHANT_ID: z.string().trim().min(8),
    CIELO_MERCHANT_KEY: z.string().trim().min(16),
    CIELO_API_URL: z.url(),
    CIELO_QUERY_URL: z.url(),
  })
  .superRefine((val, ctx) => {
    validateCieloUrl(val.CIELO_API_URL, val.CIELO_ENV, "CIELO_API_URL", ctx);
    validateCieloUrl(
      val.CIELO_QUERY_URL,
      val.CIELO_ENV,
      "CIELO_QUERY_URL",
      ctx,
    );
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

/**
 * Returns true when the `fake` payment provider is permitted (F3b-01, F3b-02 AC-7).
 * Strictly forbidden in production (`NODE_ENV === "production"`), with a single narrow
 * loopback-only escape hatch for local Playwright E2E running `next start` against `127.0.0.1`/`localhost`.
 */
export function isFakeProviderAllowed(
  source?: Record<string, string | undefined>,
): boolean {
  if (!isProductionRuntime(source)) {
    return true;
  }
  const allowLocalE2e = source
    ? source.FAKE_PAYMENT_ALLOW_LOCAL_E2E === "true"
    : getEnv().FAKE_PAYMENT_ALLOW_LOCAL_E2E === "true";
  if (!allowLocalE2e) {
    return false;
  }
  const appUrl = source
    ? source.NEXT_PUBLIC_APP_URL
    : getEnv().NEXT_PUBLIC_APP_URL;
  if (!appUrl) {
    return false;
  }
  try {
    const parsed = new URL(appUrl);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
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
  if (!isFakeProviderAllowed(source)) {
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
    return isFakeProviderAllowed(source);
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
