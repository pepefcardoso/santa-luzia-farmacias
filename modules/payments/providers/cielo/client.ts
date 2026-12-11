import "server-only";
import type { Logger } from "pino";
import { logger as defaultLogger } from "@/lib/logger";
import {
  cieloErrorArraySchema,
  cieloMerchantOrderQueryResponseSchema,
  cieloSaleResponseSchema,
  cieloSopAccessTokenResponseSchema,
  cieloSopOAuthResponseSchema,
  cieloVoidResponseSchema,
  type CieloCreateCreditCardRequestDto,
  type CieloCreatePixRequestDto,
  type CieloMerchantOrderQueryResponseDto,
  type CieloSaleResponseDto,
  type CieloVoidResponseDto,
} from "./dto";

export const CIELO_DEFAULT_TIMEOUT_MS = 5_000;

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      (error as { code?: string }).code === "ABORT_ERR")
  );
}

export type CieloErrorCode =
  | "CieloTimeout"
  | "CieloNetworkError"
  | "CieloServerError"
  | "CieloClientError"
  | "CieloInvalidResponse";

export class CieloError extends Error {
  readonly code: CieloErrorCode;
  readonly retriable: boolean;
  readonly httpStatus?: number;
  readonly userMessage: string;

  constructor(params: {
    code: CieloErrorCode;
    message: string;
    userMessage?: string;
    retriable: boolean;
    httpStatus?: number;
  }) {
    super(params.message);
    this.name = "CieloError";
    this.code = params.code;
    this.retriable = params.retriable;
    this.httpStatus = params.httpStatus;
    this.userMessage =
      params.userMessage ??
      "Não foi possível processar a comunicação com o meio de pagamento. Tente novamente em instantes.";
  }
}

export class CieloTimeoutError extends CieloError {
  constructor(operation: string, timeoutMs: number) {
    super({
      code: "CieloTimeout",
      message: `Cielo request timed out after ${timeoutMs}ms (${operation}).`,
      retriable: true,
    });
    this.name = "CieloTimeoutError";
  }
}

export class CieloHttpError extends CieloError {
  readonly providerErrorCode?: string;

  constructor(params: {
    operation: string;
    httpStatus: number;
    providerErrorCode?: string;
  }) {
    const retriable = params.httpStatus >= 500 || params.httpStatus === 429;
    super({
      code: retriable ? "CieloServerError" : "CieloClientError",
      message: `Cielo HTTP ${params.httpStatus} on ${params.operation}${params.providerErrorCode ? ` (${params.providerErrorCode})` : ""}.`,
      retriable,
      httpStatus: params.httpStatus,
    });
    this.name = "CieloHttpError";
    this.providerErrorCode = params.providerErrorCode;
  }
}

export class CieloInvalidResponseError extends CieloError {
  constructor(operation: string) {
    super({
      code: "CieloInvalidResponse",
      message: `Cielo returned an unexpected response payload on ${operation}.`,
      retriable: false,
    });
    this.name = "CieloInvalidResponseError";
  }
}

/**
 * Thrown when Cielo rejects a reused or expired Silent Order Post `PaymentToken`
 * (Cielo error code `180`: "The provided Card PaymentToken was not found").
 * Uses `code = "TokenReused"` to align with `startCardPayment` domain handling.
 */
export class CieloTokenReusedError extends Error {
  readonly code = "TokenReused" as const;
  readonly retriable = false;
  readonly httpStatus = 400;

  constructor() {
    super("Cielo rejected expired or already-used card PaymentToken.");
    this.name = "CieloTokenReusedError";
  }
}

export interface CieloClientOptions {
  readonly apiUrl: string;
  readonly queryUrl: string;
  readonly merchantId: string;
  readonly merchantKey: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

/**
 * Minimal HTTP client for Cielo E-commerce API 3.0 (F3b-04).
 * - Separate `apiUrl` (transactional: POST /1/sales, PUT /1/sales/{id}/void)
 *   and `queryUrl` (read-only: GET /1/sales/{id}, GET /1/sales?merchantOrderId=...).
 * - Native `fetch` + `AbortController` (default 5 s timeout, NO external SDK).
 * - Validates EVERY external response with Zod.
 * - Credential headers (`MerchantId`, `MerchantKey`) assembled ONLY here and
 *   NEVER logged or included in thrown errors (AC-4).
 */
export class CieloClient {
  private readonly apiUrl: string;
  private readonly queryUrl: string;
  private readonly merchantId: string;
  private readonly merchantKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly log: Logger;

  constructor(options: CieloClientOptions) {
    this.apiUrl = options.apiUrl.replace(/\/+$/, "");
    this.queryUrl = options.queryUrl.replace(/\/+$/, "");
    this.merchantId = options.merchantId;
    this.merchantKey = options.merchantKey;
    this.timeoutMs = options.timeoutMs ?? CIELO_DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.log = options.logger ?? defaultLogger;
  }

  async createPixSale(
    body: CieloCreatePixRequestDto,
    requestId?: string,
  ): Promise<CieloSaleResponseDto> {
    const raw = await this.requestJson(
      this.apiUrl,
      "POST",
      "/1/sales",
      "createPixSale",
      { body, requestId },
    );
    const parsed = cieloSaleResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.error(
        {
          provider: "cielo",
          operation: "createPixSale",
          issueCount: parsed.error.issues.length,
        },
        "Cielo response failed Zod validation",
      );
      throw new CieloInvalidResponseError("createPixSale");
    }
    return parsed.data;
  }

  async createCreditCardSale(
    body: CieloCreateCreditCardRequestDto,
    requestId?: string,
  ): Promise<CieloSaleResponseDto> {
    let raw: unknown;
    try {
      raw = await this.requestJson(
        this.apiUrl,
        "POST",
        "/1/sales",
        "createCreditCardSale",
        { body, requestId },
      );
    } catch (error) {
      if (
        error instanceof CieloHttpError &&
        error.httpStatus === 400 &&
        error.providerErrorCode === "180"
      ) {
        throw new CieloTokenReusedError();
      }
      throw error;
    }

    const parsed = cieloSaleResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.error(
        {
          provider: "cielo",
          operation: "createCreditCardSale",
          issueCount: parsed.error.issues.length,
        },
        "Cielo response failed Zod validation",
      );
      throw new CieloInvalidResponseError("createCreditCardSale");
    }
    return parsed.data;
  }

  async getSaleByPaymentId(paymentId: string): Promise<CieloSaleResponseDto> {
    const raw = await this.requestJson(
      this.queryUrl,
      "GET",
      `/1/sales/${encodeURIComponent(paymentId)}`,
      "getSaleByPaymentId",
    );
    const parsed = cieloSaleResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.error(
        {
          provider: "cielo",
          operation: "getSaleByPaymentId",
          providerRef: paymentId,
          issueCount: parsed.error.issues.length,
        },
        "Cielo response failed Zod validation",
      );
      throw new CieloInvalidResponseError("getSaleByPaymentId");
    }
    return parsed.data;
  }

  /**
   * Queries Cielo by `MerchantOrderId` to prevent duplicate Pix creation on retry.
   * Returns `null` if Cielo responds with 404 (not found).
   */
  async findSalesByMerchantOrderId(
    merchantOrderId: string,
  ): Promise<CieloMerchantOrderQueryResponseDto | null> {
    try {
      const raw = await this.requestJson(
        this.queryUrl,
        "GET",
        `/1/sales?merchantOrderId=${encodeURIComponent(merchantOrderId)}`,
        "findSalesByMerchantOrderId",
      );
      const parsed = cieloMerchantOrderQueryResponseSchema.safeParse(raw);
      if (!parsed.success) {
        this.log.error(
          {
            provider: "cielo",
            operation: "findSalesByMerchantOrderId",
            issueCount: parsed.error.issues.length,
          },
          "Cielo response failed Zod validation",
        );
        throw new CieloInvalidResponseError("findSalesByMerchantOrderId");
      }
      return parsed.data;
    } catch (error) {
      if (error instanceof CieloHttpError && error.httpStatus === 404) {
        return null;
      }
      throw error;
    }
  }

  async voidSale(
    paymentId: string,
    amountCents: number,
    requestId?: string,
  ): Promise<CieloVoidResponseDto> {
    const raw = await this.requestJson(
      this.apiUrl,
      "PUT",
      `/1/sales/${encodeURIComponent(paymentId)}/void?amount=${encodeURIComponent(String(amountCents))}`,
      "voidSale",
      { requestId },
    );
    const parsed = cieloVoidResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.error(
        {
          provider: "cielo",
          operation: "voidSale",
          providerRef: paymentId,
          issueCount: parsed.error.issues.length,
        },
        "Cielo response failed Zod validation",
      );
      throw new CieloInvalidResponseError("voidSale");
    }
    return parsed.data;
  }

  private async requestJson(
    baseUrl: string,
    method: "GET" | "POST" | "PUT",
    path: string,
    operation: string,
    options?: {
      body?: unknown;
      requestId?: string;
    },
  ): Promise<unknown> {
    const url = `${baseUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    const headers: Record<string, string> = {
      Accept: "application/json",
      MerchantId: this.merchantId,
      MerchantKey: this.merchantKey,
    };
    if (options?.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options?.requestId) {
      headers["RequestId"] = options.requestId;
    }

    let response: Response;
    let rawText = "";
    try {
      try {
        response = await this.fetchFn(url, {
          method,
          headers,
          body:
            options?.body !== undefined
              ? JSON.stringify(options.body)
              : undefined,
          signal: controller.signal,
        });
      } catch (error) {
        if (isAbortError(error)) {
          this.log.warn(
            {
              provider: "cielo",
              operation,
              timeoutMs: this.timeoutMs,
              retriable: true,
            },
            "Cielo HTTP request timed out",
          );
          throw new CieloTimeoutError(operation, this.timeoutMs);
        }
        this.log.warn(
          {
            provider: "cielo",
            operation,
            retriable: true,
          },
          "Cielo HTTP network error",
        );
        throw new CieloError({
          code: "CieloNetworkError",
          message: `Cielo network error on ${operation}.`,
          retriable: true,
        });
      }

      try {
        rawText = await response.text();
      } catch (error) {
        if (isAbortError(error)) {
          this.log.warn(
            {
              provider: "cielo",
              operation,
              timeoutMs: this.timeoutMs,
              retriable: true,
            },
            "Cielo HTTP body read timed out",
          );
          throw new CieloTimeoutError(operation, this.timeoutMs);
        }
        rawText = "";
      }
    } finally {
      clearTimeout(timer);
    }
    let jsonBody: unknown = null;
    if (rawText.length > 0) {
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        jsonBody = null;
      }
    }

    if (!response.ok) {
      const parsedErr = cieloErrorArraySchema.safeParse(jsonBody);
      const firstCode = parsedErr.success ? parsedErr.data[0]?.Code : undefined;
      const providerErrorCode =
        firstCode !== undefined ? String(firstCode) : undefined;
      const retriable = response.status >= 500 || response.status === 429;

      this.log.warn(
        {
          provider: "cielo",
          operation,
          httpStatus: response.status,
          providerErrorCode,
          retriable,
        },
        "Cielo HTTP error response",
      );

      throw new CieloHttpError({
        operation,
        httpStatus: response.status,
        providerErrorCode,
      });
    }

    if (jsonBody === null) {
      this.log.error(
        {
          provider: "cielo",
          operation,
          httpStatus: response.status,
        },
        "Cielo returned non-JSON success response",
      );
      throw new CieloInvalidResponseError(operation);
    }

    return jsonBody;
  }
}

export const CIELO_SOP_DEFAULT_TTL_SECONDS = 20 * 60;
export const CIELO_SOP_MIN_TTL_SECONDS = 60;
export const CIELO_SOP_MAX_TTL_SECONDS = 60 * 60;

export interface CieloSopAccessTokenResult {
  readonly accessToken: string;
  readonly ttlSeconds: number;
}

const CIELO_SOP_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function parseCieloSopTimestampAsUtcMs(raw: unknown): number | null {
  if (typeof raw !== "string") {
    return null;
  }
  const match = CIELO_SOP_TIMESTAMP_REGEX.exec(raw.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }
  return utcMs;
}

/**
 * Computes Cielo SOP `AccessToken` TTL in seconds from the official documented
 * `Issued` and `ExpiresIn` timestamps (`AAAA-MM-DDTHH:MM:SS`, FIX-A).
 *
 * Because both timestamps are converted using the same UTC reference, the difference
 * is independent of Cielo's undocumented timezone. Rejects any undocumented format
 * (loose numbers, `HH:MM:SS`, fractional seconds, timezone offsets), inverted order,
 * or TTL outside `[60 s, 3600 s]`.
 */
export function computeCieloSopTtlSeconds(
  issued: unknown,
  expiresIn: unknown,
): number | null {
  const issuedMs = parseCieloSopTimestampAsUtcMs(issued);
  const expiresMs = parseCieloSopTimestampAsUtcMs(expiresIn);
  if (issuedMs === null || expiresMs === null) {
    return null;
  }
  const diffSeconds = Math.floor((expiresMs - issuedMs) / 1_000);
  if (
    diffSeconds < CIELO_SOP_MIN_TTL_SECONDS ||
    diffSeconds > CIELO_SOP_MAX_TTL_SECONDS
  ) {
    return null;
  }
  return diffSeconds;
}

export interface IssueCieloSopAccessTokenOptions {
  readonly authUrl: string;
  readonly sopUrl: string;
  readonly merchantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

/**
 * Server-to-server helper that requests a short-lived (20 min) Silent Order Post `AccessToken`
 * from Cielo/Braspag (OAuth2 -> `POST /post/api/public/v2/accesstoken`) and computes its
 * relative TTL in seconds from `Issued` and `ExpiresIn` (FIX-A, FIX-B).
 *
 * ZERO card data touches this function; `clientSecret`, OAuth `access_token`, and SOP `AccessToken`
 * are NEVER logged or included in thrown errors.
 */
export async function issueCieloSopAccessTokenWithMeta(
  options: IssueCieloSopAccessTokenOptions,
): Promise<CieloSopAccessTokenResult> {
  const timeoutMs = options.timeoutMs ?? CIELO_DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? fetch;
  const log = options.logger ?? defaultLogger;

  const fetchWithTimeout = async (
    url: string,
    init: RequestInit,
    operation: string,
  ): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    let rawText = "";
    try {
      try {
        response = await fetchFn(url, { ...init, signal: controller.signal });
      } catch (error) {
        if (isAbortError(error)) {
          log.warn(
            { provider: "cielo", operation, timeoutMs, retriable: true },
            "Cielo SOP HTTP request timed out",
          );
          throw new CieloTimeoutError(operation, timeoutMs);
        }
        log.warn(
          { provider: "cielo", operation, retriable: true },
          "Cielo SOP HTTP network error",
        );
        throw new CieloError({
          code: "CieloNetworkError",
          message: `Cielo SOP network error on ${operation}.`,
          retriable: true,
        });
      }

      try {
        rawText = await response.text();
      } catch (error) {
        if (isAbortError(error)) {
          log.warn(
            { provider: "cielo", operation, timeoutMs, retriable: true },
            "Cielo SOP HTTP body read timed out",
          );
          throw new CieloTimeoutError(operation, timeoutMs);
        }
        rawText = "";
      }
    } finally {
      clearTimeout(timer);
    }
    let jsonBody: unknown = null;
    if (rawText.length > 0) {
      try {
        jsonBody = JSON.parse(rawText);
      } catch {
        jsonBody = null;
      }
    }

    if (!response.ok) {
      log.warn(
        {
          provider: "cielo",
          operation,
          httpStatus: response.status,
          retriable: response.status >= 500 || response.status === 429,
        },
        "Cielo SOP HTTP error response",
      );
      throw new CieloHttpError({ operation, httpStatus: response.status });
    }

    if (jsonBody === null) {
      throw new CieloInvalidResponseError(operation);
    }
    return jsonBody;
  };

  const basicCreds = Buffer.from(
    `${options.clientId}:${options.clientSecret}`,
    "utf8",
  ).toString("base64");

  const oauthRaw = await fetchWithTimeout(
    options.authUrl,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basicCreds}`,
      },
      body: "grant_type=client_credentials",
    },
    "sopOAuthToken",
  );

  const oauthParsed = cieloSopOAuthResponseSchema.safeParse(oauthRaw);
  if (!oauthParsed.success) {
    throw new CieloInvalidResponseError("sopOAuthToken");
  }

  const sopUrl = options.sopUrl.replace(/\/+$/, "");
  const sopRaw = await fetchWithTimeout(
    `${sopUrl}/post/api/public/v2/accesstoken`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        MerchantId: options.merchantId,
        Authorization: `Bearer ${oauthParsed.data.access_token}`,
      },
    },
    "sopAccessToken",
  );

  const sopParsed = cieloSopAccessTokenResponseSchema.safeParse(sopRaw);
  if (!sopParsed.success) {
    throw new CieloInvalidResponseError("sopAccessToken");
  }

  const parsedTtlSeconds = computeCieloSopTtlSeconds(
    sopParsed.data.Issued,
    sopParsed.data.ExpiresIn,
  );
  if (parsedTtlSeconds === null) {
    const reason =
      sopParsed.data.Issued === undefined ||
      sopParsed.data.ExpiresIn === undefined
        ? "ttl_missing"
        : "ttl_invalid";
    log.warn(
      { provider: "cielo", operation: "sopAccessToken", reason },
      "Cielo SOP AccessToken TTL fell back to documented 20-minute default",
    );
  }
  const ttlSeconds = parsedTtlSeconds ?? CIELO_SOP_DEFAULT_TTL_SECONDS;

  return {
    accessToken: sopParsed.data.AccessToken,
    ttlSeconds,
  };
}

export async function issueCieloSopAccessToken(
  options: IssueCieloSopAccessTokenOptions,
): Promise<string> {
  const result = await issueCieloSopAccessTokenWithMeta(options);
  return result.accessToken;
}
