import "server-only";
import type { Logger } from "pino";
import { logger as defaultLogger } from "@/lib/logger";
import {
  PROVIDER_DEFAULT_TIMEOUT_MS,
  ProviderHttpError,
  ProviderInvalidResponseError,
  ProviderNetworkError,
  ProviderQuotaError,
  ProviderTimeoutError,
} from "./types";

export interface ProviderFetchJsonOptions {
  readonly provider: string;
  readonly operation: string;
  readonly url: string;
  readonly method?: "GET" | "POST";
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
  /** Treat HTTP 404 as `{ notFound: true }` instead of throwing `ProviderHttpError`. */
  readonly allow404?: boolean;
  /** Treat HTTP 403/429 as `ProviderQuotaError`. */
  readonly treat403AsQuota?: boolean;
}

export type ProviderFetchJsonResult =
  | { readonly notFound: true; readonly data: null }
  | { readonly notFound: false; readonly data: unknown };

/**
 * Shared native `fetch` + `AbortController` JSON client for fulfillment providers.
 * Never logs URLs, query parameters, request bodies, or authorization headers.
 */
export async function fetchProviderJson(
  options: ProviderFetchJsonOptions,
): Promise<ProviderFetchJsonResult> {
  const timeoutMs = options.timeoutMs ?? PROVIDER_DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? fetch;
  const log = options.logger ?? defaultLogger;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...options.headers,
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  let rawText = "";
  try {
    try {
      response = await fetchFn(options.url, {
        method: options.method ?? "GET",
        headers,
        body:
          options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      const isAbort =
        error instanceof Error &&
        (error.name === "AbortError" ||
          (error as { code?: string }).code === "ABORT_ERR");
      if (isAbort) {
        log.warn(
          {
            provider: options.provider,
            operation: options.operation,
            timeoutMs,
            retriable: true,
          },
          "Fulfillment provider HTTP request timed out",
        );
        throw new ProviderTimeoutError(
          options.provider,
          options.operation,
          timeoutMs,
        );
      }
      log.warn(
        {
          provider: options.provider,
          operation: options.operation,
          retriable: true,
        },
        "Fulfillment provider HTTP network error",
      );
      throw new ProviderNetworkError(options.provider, options.operation);
    }

    if (options.allow404 && response.status === 404) {
      return { notFound: true, data: null };
    }

    if (!response.ok) {
      const isQuota =
        response.status === 429 ||
        (options.treat403AsQuota === true && response.status === 403);
      log.warn(
        {
          provider: options.provider,
          operation: options.operation,
          httpStatus: response.status,
          isQuota,
        },
        "Fulfillment provider HTTP error response",
      );
      if (isQuota) {
        throw new ProviderQuotaError(
          options.provider,
          options.operation,
          response.status,
        );
      }
      throw new ProviderHttpError(
        options.provider,
        options.operation,
        response.status,
      );
    }

    try {
      rawText = await response.text();
    } catch (error) {
      const isAbort =
        error instanceof Error &&
        (error.name === "AbortError" ||
          (error as { code?: string }).code === "ABORT_ERR");
      if (isAbort) {
        log.warn(
          {
            provider: options.provider,
            operation: options.operation,
            timeoutMs,
            retriable: true,
          },
          "Fulfillment provider HTTP body read timed out",
        );
        throw new ProviderTimeoutError(
          options.provider,
          options.operation,
          timeoutMs,
        );
      }
      rawText = "";
    }
  } finally {
    clearTimeout(timer);
  }
  if (rawText.trim().length === 0) {
    log.warn(
      {
        provider: options.provider,
        operation: options.operation,
        httpStatus: response.status,
      },
      "Fulfillment provider returned empty response",
    );
    throw new ProviderInvalidResponseError(options.provider, options.operation);
  }

  try {
    return { notFound: false, data: JSON.parse(rawText) };
  } catch {
    log.warn(
      {
        provider: options.provider,
        operation: options.operation,
        httpStatus: response.status,
      },
      "Fulfillment provider returned invalid JSON",
    );
    throw new ProviderInvalidResponseError(options.provider, options.operation);
  }
}
