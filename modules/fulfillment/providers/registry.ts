import "server-only";
import type { Logger } from "pino";
import { parseOrsEnv } from "../env";
import { BrasilApiCepProvider } from "./brasilapi";
import { OpenRouteServiceProvider } from "./ors";
import {
  UnsupportedDistanceProviderError,
  type CepProvider,
  type DistanceProviderName,
  type GeocodeProvider,
  type RouteProvider,
} from "./types";
import { ViaCepProvider } from "./viacep";

export interface FulfillmentProviderOverrides {
  readonly primaryCepProvider?: CepProvider;
  readonly fallbackCepProvider?: CepProvider;
  readonly geocodeProvider?: GeocodeProvider;
  readonly routeProvider?: RouteProvider;
  readonly orsEnvSource?: Record<string, string | undefined>;
  readonly viaCepBaseUrl?: string;
  readonly brasilApiBaseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

export function resolveCepProviders(overrides?: FulfillmentProviderOverrides): {
  readonly primary: CepProvider;
  readonly fallback: CepProvider;
} {
  return {
    primary:
      overrides?.primaryCepProvider ??
      new ViaCepProvider({
        baseUrl: overrides?.viaCepBaseUrl,
        timeoutMs: overrides?.timeoutMs,
        fetchFn: overrides?.fetchFn,
        logger: overrides?.logger,
      }),
    fallback:
      overrides?.fallbackCepProvider ??
      new BrasilApiCepProvider({
        baseUrl: overrides?.brasilApiBaseUrl,
        timeoutMs: overrides?.timeoutMs,
        fetchFn: overrides?.fetchFn,
        logger: overrides?.logger,
      }),
  };
}

/**
 * Resolves the configured `GeocodeProvider` & `RouteProvider` for `delivery.distanceProvider`.
 * - `"ors"` -> OpenRouteService adapter (lazy env validation via `parseOrsEnv`).
 * - `"google"` -> not supported in F3d-02; throws `UnsupportedDistanceProviderError`.
 */
export function resolveDistanceProviders(
  providerName: DistanceProviderName,
  overrides?: FulfillmentProviderOverrides,
): {
  readonly name: "ors";
  readonly geocodeProvider: GeocodeProvider;
  readonly routeProvider: RouteProvider;
} {
  if (providerName !== "ors") {
    throw new UnsupportedDistanceProviderError(providerName);
  }

  if (overrides?.geocodeProvider && overrides?.routeProvider) {
    return {
      name: "ors",
      geocodeProvider: overrides.geocodeProvider,
      routeProvider: overrides.routeProvider,
    };
  }

  const orsEnv = parseOrsEnv(overrides?.orsEnvSource);
  const ors = new OpenRouteServiceProvider({
    apiKey: orsEnv.apiKey,
    baseUrl: orsEnv.baseUrl,
    timeoutMs: overrides?.timeoutMs,
    fetchFn: overrides?.fetchFn,
    logger: overrides?.logger,
  });

  return {
    name: "ors",
    geocodeProvider: overrides?.geocodeProvider ?? ors,
    routeProvider: overrides?.routeProvider ?? ors,
  };
}
