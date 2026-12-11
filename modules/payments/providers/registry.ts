import "server-only";
import type { DbExecutor } from "@/lib/db/types";
import { getEnv } from "@/lib/env";
import { err, ok, type Result } from "@/lib/result";
import { EMPTY_CSP_ORIGINS, type CspExtraOrigins } from "@/lib/security-headers";
import { systemClock, type Clock } from "@/lib/time";
import { getSetting } from "@/modules/settings/queries";
import type {
  CieloSopClientConfig,
  PaymentError,
  PaymentMethod,
  PaymentProviderName,
} from "../dto";
import {
  isFakeProviderAllowed,
  parseCieloEnv,
  parseFakePaymentEnv,
  parsePagBankEnv,
  resolveCieloSopCspTarget,
  resolveCieloSopRuntimeConfig,
} from "../env";
import type { PaymentProvider } from "../provider";
import {
  CieloPaymentProvider,
  issueCieloSopAccessTokenWithMeta,
} from "./cielo";
import { resolveCieloCspOrigins } from "./cielo/csp";
import { FAKE_PROVIDER_CSP_ORIGINS } from "./fake/csp";
import { FakePaymentProvider } from "./fake/fake-provider";
import { PagBankPaymentProvider } from "./pagbank";
import { PAGBANK_PROVIDER_CSP_ORIGINS } from "./pagbank/csp";

export interface ProviderRegistryOptions {
  db?: DbExecutor;
  clock?: Clock;
  env?: Record<string, string | undefined>;
  /** Optional provider overrides (used in tests or custom wiring). */
  providers?: Partial<Record<PaymentProviderName, PaymentProvider>>;
}

const GLOBAL_FAKE_PROVIDER_KEY = "__santaLuziaFakePaymentProvider";

function getGlobalFakeProvider(): FakePaymentProvider | null {
  const g = globalThis as unknown as Record<
    string,
    FakePaymentProvider | null | undefined
  >;
  return g[GLOBAL_FAKE_PROVIDER_KEY] ?? null;
}

function setGlobalFakeProvider(instance: FakePaymentProvider | null): void {
  const g = globalThis as unknown as Record<
    string,
    FakePaymentProvider | null | undefined
  >;
  g[GLOBAL_FAKE_PROVIDER_KEY] = instance;
}

function getDefaultFakeProvider(
  options?: Pick<ProviderRegistryOptions, "env" | "clock">,
): FakePaymentProvider {
  const hasCustomClock = Boolean(
    options?.clock && options.clock !== systemClock,
  );
  if (hasCustomClock || options?.env) {
    const fakeEnv = parseFakePaymentEnv(options?.env);
    return new FakePaymentProvider({
      webhookSecret: fakeEnv.FAKE_PAYMENT_WEBHOOK_SECRET,
      clock: options?.clock,
    });
  }
  let instance = getGlobalFakeProvider();
  if (!instance) {
    const fakeEnv = parseFakePaymentEnv();
    instance = new FakePaymentProvider({
      webhookSecret: fakeEnv.FAKE_PAYMENT_WEBHOOK_SECRET,
    });
    setGlobalFakeProvider(instance);
  }
  return instance;
}

export function resetDefaultFakeProviderForTests(): void {
  getGlobalFakeProvider()?.reset();
  setGlobalFakeProvider(null);
}

/**
 * Resolves a `PaymentProvider` by explicit provider name, validating credentials lazily
 * ONLY for the requested provider (F3b-01, ADR-004).
 * The `fake` provider is NEVER allowed in production (`NODE_ENV === "production"`).
 */
export function resolveProviderByName(
  providerName: PaymentProviderName,
  options?: ProviderRegistryOptions,
): Result<PaymentProvider, PaymentError> {
  if (providerName === "fake" && !isFakeProviderAllowed(options?.env)) {
    return err({
      code: "ProviderNotSupported",
      message: "Provedor de testes (fake) não é permitido em produção.",
    });
  }

  const override = options?.providers?.[providerName];
  if (override) {
    return ok(override);
  }

  if (providerName === "fake") {
    try {
      return ok(getDefaultFakeProvider(options));
    } catch {
      return err({
        code: "ProviderNotConfigured",
        message: "Provedor fake não configurado.",
      });
    }
  }

  if (providerName === "pagbank") {
    let pagbankEnv;
    try {
      pagbankEnv = parsePagBankEnv(options?.env);
    } catch {
      return err({
        code: "ProviderNotConfigured",
        message: "Credenciais do PagBank não configuradas no ambiente.",
      });
    }
    const appUrl =
      options?.env?.NEXT_PUBLIC_APP_URL ?? getEnv().NEXT_PUBLIC_APP_URL;
    return ok(
      new PagBankPaymentProvider({
        baseUrl: pagbankEnv.PAGBANK_BASE_URL,
        token: pagbankEnv.PAGBANK_TOKEN,
        appUrl,
        clock: options?.clock,
      }),
    );
  }

  if (providerName === "cielo") {
    let cieloEnv;
    try {
      cieloEnv = parseCieloEnv(options?.env);
    } catch {
      return err({
        code: "ProviderNotConfigured",
        message: "Credenciais da Cielo não configuradas no ambiente.",
      });
    }
    return ok(
      new CieloPaymentProvider({
        apiUrl: cieloEnv.CIELO_API_URL,
        queryUrl: cieloEnv.CIELO_QUERY_URL,
        merchantId: cieloEnv.CIELO_MERCHANT_ID,
        merchantKey: cieloEnv.CIELO_MERCHANT_KEY,
        pixProvider: cieloEnv.CIELO_ENV === "sandbox" ? "Cielo" : "Cielo2",
        clock: options?.clock,
      }),
    );
  }

  return err({
    code: "UnknownProvider",
    message: "Provedor de pagamento desconhecido.",
  });
}

/**
 * Resolves the active `PaymentProvider` for a payment method using `app_setting`
 * (`payments.pix.provider` / `payments.card.provider`).
 */
export async function resolveProviderForMethod(
  method: PaymentMethod,
  options?: ProviderRegistryOptions,
): Promise<Result<PaymentProvider, PaymentError>> {
  const settingKey =
    method === "pix" ? "payments.pix.provider" : "payments.card.provider";
  const providerName = await getSetting(settingKey, {
    db: options?.db,
    fresh: true,
  });

  return resolveProviderByName(providerName, options);
}

const STATIC_PROVIDER_CSP_MAP: Readonly<
  Record<Exclude<PaymentProviderName, "cielo">, CspExtraOrigins>
> = {
  fake: FAKE_PROVIDER_CSP_ORIGINS,
  pagbank: PAGBANK_PROVIDER_CSP_ORIGINS,
};

/**
 * Returns the CSP origins required ONLY by the given payment provider on `/pagar/*` (F3c-01 AC-6, F3c-04 AC-4).
 * For Cielo, returns the single `connect-src` origin matching `(CIELO_ENV, CIELO_SOP_PROVIDER)`.
 */
export function getProviderCspOrigins(
  providerName: PaymentProviderName,
  overrides?: Partial<Record<PaymentProviderName, CspExtraOrigins>>,
  env?: Record<string, string | undefined>,
): CspExtraOrigins {
  if (overrides?.[providerName]) {
    return overrides[providerName];
  }
  if (providerName === "cielo") {
    try {
      const target = resolveCieloSopCspTarget(env);
      return resolveCieloCspOrigins(target.environment, target.provider);
    } catch {
      return EMPTY_CSP_ORIGINS;
    }
  }
  return STATIC_PROVIDER_CSP_MAP[providerName] ?? EMPTY_CSP_ORIGINS;
}

/**
 * Resolves the non-secret client configuration for Cielo Silent Order Post (F3c-04).
 * Keeps Cielo SOP HTTP calls encapsulated inside `modules/payments/providers/**`.
 */
export async function resolveCieloSopClientConfig(
  source?: Record<string, string | undefined>,
  clock?: Clock,
): Promise<CieloSopClientConfig | undefined> {
  const sopCfg = resolveCieloSopRuntimeConfig(source);
  if (!sopCfg) {
    return undefined;
  }

  let accessToken: string | null = null;
  let accessTokenExpiresAtIso: string | null = null;
  if (sopCfg.clientId && sopCfg.clientSecret) {
    try {
      const issued = await issueCieloSopAccessTokenWithMeta({
        authUrl: sopCfg.authUrl,
        sopUrl: sopCfg.sopUrl,
        merchantId: sopCfg.merchantId,
        clientId: sopCfg.clientId,
        clientSecret: sopCfg.clientSecret,
        clock,
      });
      accessToken = issued.accessToken;
      accessTokenExpiresAtIso = issued.expiresAtIso;
    } catch {
      accessToken = null;
      accessTokenExpiresAtIso = null;
    }
  }

  return {
    environment: sopCfg.environment,
    provider: sopCfg.sopProvider,
    accessToken,
    accessTokenExpiresAtIso,
  };
}
