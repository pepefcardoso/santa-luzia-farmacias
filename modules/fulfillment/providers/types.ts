import type { GeoCoordinates } from "../geo";

export const PROVIDER_DEFAULT_TIMEOUT_MS = 3_000;

export type CepProviderName = "viacep" | "brasilapi";
export type DistanceProviderName = "ors" | "google";
export type GeocodePrecision = "address" | "cep";

export interface CepAddress {
  readonly cep: string;
  readonly street: string;
  readonly neighborhood: string;
  readonly city: string;
  readonly state: string;
  readonly ibgeCode: string | null;
  readonly coordinates: GeoCoordinates | null;
  readonly provider: CepProviderName;
}

export interface GeocodeQuery {
  readonly street: string;
  readonly number: string;
  readonly city: string;
  readonly state: string;
  readonly cep: string;
}

export interface GeocodeResult {
  readonly lat: number;
  readonly lng: number;
  readonly precision: GeocodePrecision;
  readonly provider: string;
}

export interface RouteResult {
  readonly distanceM: number;
  readonly durationS: number;
  readonly provider: string;
}

export interface CepProvider {
  readonly name: CepProviderName;
  /**
   * Resolves a validated 8-digit CEP.
   * Returns `null` when the CEP is definitively not found (`{ erro: true }` or 404).
   * Throws a typed `FulfillmentProviderError` on timeout, network, HTTP, or schema errors.
   */
  lookupCep(cep8: string): Promise<CepAddress | null>;
}

export interface GeocodeProvider {
  readonly name: string;
  /**
   * Geocodes a minimal address (street, number, city, state, CEP ONLY).
   * Returns `null` when no feature matches.
   * Throws a typed `FulfillmentProviderError` on timeout, network, HTTP, quota, or schema errors.
   */
  geocode(query: GeocodeQuery): Promise<GeocodeResult | null>;
}

export interface RouteProvider {
  readonly name: string;
  /**
   * Calculates driving-car route distance (meters) and duration (seconds).
   * Throws a typed `FulfillmentProviderError` on timeout, network, HTTP, quota, or schema errors.
   */
  route(origin: GeoCoordinates, destination: GeoCoordinates): Promise<RouteResult>;
}

export type FulfillmentProviderErrorCode =
  | "ProviderTimeout"
  | "ProviderNetworkError"
  | "ProviderServerError"
  | "ProviderClientError"
  | "ProviderQuotaExceeded"
  | "ProviderInvalidResponse"
  | "UnsupportedDistanceProvider";

export class FulfillmentProviderError extends Error {
  readonly provider: string;
  readonly code: FulfillmentProviderErrorCode;
  readonly retriable: boolean;
  readonly httpStatus?: number;

  constructor(params: {
    provider: string;
    code: FulfillmentProviderErrorCode;
    message: string;
    retriable: boolean;
    httpStatus?: number;
  }) {
    super(params.message);
    this.name = "FulfillmentProviderError";
    this.provider = params.provider;
    this.code = params.code;
    this.retriable = params.retriable;
    this.httpStatus = params.httpStatus;
  }
}

export class ProviderTimeoutError extends FulfillmentProviderError {
  constructor(provider: string, operation: string, timeoutMs: number) {
    super({
      provider,
      code: "ProviderTimeout",
      message: `${provider} request timed out after ${timeoutMs}ms (${operation}).`,
      retriable: true,
    });
    this.name = "ProviderTimeoutError";
  }
}

export class ProviderNetworkError extends FulfillmentProviderError {
  constructor(provider: string, operation: string) {
    super({
      provider,
      code: "ProviderNetworkError",
      message: `${provider} network error on ${operation}.`,
      retriable: true,
    });
    this.name = "ProviderNetworkError";
  }
}

export class ProviderHttpError extends FulfillmentProviderError {
  constructor(provider: string, operation: string, httpStatus: number) {
    const retriable = httpStatus >= 500 || httpStatus === 429;
    super({
      provider,
      code: retriable ? "ProviderServerError" : "ProviderClientError",
      message: `${provider} HTTP ${httpStatus} on ${operation}.`,
      retriable,
      httpStatus,
    });
    this.name = "ProviderHttpError";
  }
}

export class ProviderQuotaError extends FulfillmentProviderError {
  constructor(provider: string, operation: string, httpStatus: number) {
    super({
      provider,
      code: "ProviderQuotaExceeded",
      message: `${provider} quota/rate limit exceeded (HTTP ${httpStatus}) on ${operation}.`,
      retriable: true,
      httpStatus,
    });
    this.name = "ProviderQuotaError";
  }
}

export class ProviderInvalidResponseError extends FulfillmentProviderError {
  constructor(provider: string, operation: string) {
    super({
      provider,
      code: "ProviderInvalidResponse",
      message: `${provider} returned an invalid response payload on ${operation}.`,
      retriable: false,
    });
    this.name = "ProviderInvalidResponseError";
  }
}

export class UnsupportedDistanceProviderError extends FulfillmentProviderError {
  constructor(provider: string) {
    super({
      provider,
      code: "UnsupportedDistanceProvider",
      message: `Distance provider "${provider}" is not supported.`,
      retriable: false,
    });
    this.name = "UnsupportedDistanceProviderError";
  }
}
