import "server-only";
import type { DbExecutor } from "@/lib/db/types";
import { err, ok, type Result } from "@/lib/result";
import type { Clock } from "@/lib/time";
import { getSetting } from "@/modules/settings/queries";
import type {
  PaymentError,
  PaymentMethod,
  PaymentProviderName,
} from "../dto";
import {
  isProductionRuntime,
  parseCieloEnv,
  parseFakePaymentEnv,
  parsePagBankEnv,
} from "../env";
import type { PaymentProvider } from "../provider";
import { FakePaymentProvider } from "./fake/fake-provider";

export interface ProviderRegistryOptions {
  db?: DbExecutor;
  clock?: Clock;
  env?: Record<string, string | undefined>;
  /** Optional provider overrides (used in tests or custom wiring). */
  providers?: Partial<Record<PaymentProviderName, PaymentProvider>>;
}

let defaultFakeInstance: FakePaymentProvider | null = null;

function getDefaultFakeProvider(
  options?: Pick<ProviderRegistryOptions, "env" | "clock">,
): FakePaymentProvider {
  if (options?.clock || options?.env) {
    const fakeEnv = parseFakePaymentEnv(options.env);
    return new FakePaymentProvider({
      webhookSecret: fakeEnv.FAKE_PAYMENT_WEBHOOK_SECRET,
      clock: options.clock,
    });
  }
  if (!defaultFakeInstance) {
    const fakeEnv = parseFakePaymentEnv();
    defaultFakeInstance = new FakePaymentProvider({
      webhookSecret: fakeEnv.FAKE_PAYMENT_WEBHOOK_SECRET,
    });
  }
  return defaultFakeInstance;
}

export function resetDefaultFakeProviderForTests(): void {
  defaultFakeInstance?.reset();
  defaultFakeInstance = null;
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
  if (providerName === "fake" && isProductionRuntime(options?.env)) {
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
    try {
      parsePagBankEnv(options?.env);
    } catch {
      return err({
        code: "ProviderNotConfigured",
        message: "Credenciais do PagBank não configuradas no ambiente.",
      });
    }
    return err({
      code: "ProviderNotSupported",
      message:
        "Adapter PagBank será habilitado na etapa F3b-03 (credenciais válidas).",
    });
  }

  if (providerName === "cielo") {
    try {
      parseCieloEnv(options?.env);
    } catch {
      return err({
        code: "ProviderNotConfigured",
        message: "Credenciais da Cielo não configuradas no ambiente.",
      });
    }
    return err({
      code: "ProviderNotSupported",
      message:
        "Adapter Cielo será habilitado na etapa F3b-04 (credenciais válidas).",
    });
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
