import "server-only";
import type { Logger } from "pino";
import { logger as defaultLogger } from "@/lib/logger";
import {
  pagbankCancelChargeResponseSchema,
  pagbankErrorResponseSchema,
  pagbankOrderResponseSchema,
  type PagBankCancelChargeRequestDto,
  type PagBankCancelChargeResponseDto,
  type PagBankCreateOrderPixRequestDto,
  type PagBankOrderResponseDto,
} from "./dto";

export const PAGBANK_DEFAULT_TIMEOUT_MS = 5_000;

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      (error as { code?: string }).code === "ABORT_ERR")
  );
}

export type PagBankErrorCode =
  | "PagBankTimeout"
  | "PagBankNetworkError"
  | "PagBankServerError"
  | "PagBankClientError"
  | "PagBankInvalidResponse"
  | "PagBankPayerTaxIdRequired"
  | "PagBankChargeNotFound";

export class PagBankError extends Error {
  readonly code: PagBankErrorCode;
  readonly retriable: boolean;
  readonly httpStatus?: number;
  readonly userMessage: string;

  constructor(params: {
    code: PagBankErrorCode;
    message: string;
    userMessage?: string;
    retriable: boolean;
    httpStatus?: number;
  }) {
    super(params.message);
    this.name = "PagBankError";
    this.code = params.code;
    this.retriable = params.retriable;
    this.httpStatus = params.httpStatus;
    this.userMessage =
      params.userMessage ??
      "Não foi possível processar a comunicação com o meio de pagamento. Tente novamente em instantes.";
  }
}

export class PagBankTimeoutError extends PagBankError {
  constructor(operation: string, timeoutMs: number) {
    super({
      code: "PagBankTimeout",
      message: `PagBank request timed out after ${timeoutMs}ms (${operation}).`,
      retriable: true,
    });
    this.name = "PagBankTimeoutError";
  }
}

export class PagBankHttpError extends PagBankError {
  readonly providerErrorCode?: string;

  constructor(params: {
    operation: string;
    httpStatus: number;
    providerErrorCode?: string;
  }) {
    const retriable = params.httpStatus >= 500 || params.httpStatus === 429;
    super({
      code: retriable ? "PagBankServerError" : "PagBankClientError",
      message: `PagBank HTTP ${params.httpStatus} on ${params.operation}${params.providerErrorCode ? ` (${params.providerErrorCode})` : ""}.`,
      retriable,
      httpStatus: params.httpStatus,
    });
    this.name = "PagBankHttpError";
    this.providerErrorCode = params.providerErrorCode;
  }
}

export class PagBankInvalidResponseError extends PagBankError {
  constructor(operation: string) {
    super({
      code: "PagBankInvalidResponse",
      message: `PagBank returned an unexpected response payload on ${operation}.`,
      retriable: false,
    });
    this.name = "PagBankInvalidResponseError";
  }
}

export class PagBankPayerTaxIdBlockedError extends PagBankError {
  constructor() {
    super({
      code: "PagBankPayerTaxIdRequired",
      message:
        "PagBank POST /orders requires customer.tax_id (CPF/CNPJ); Pix creation via PagBank is blocked pending LGPD decision.",
      userMessage:
        "Pagamento Pix via PagBank está temporariamente indisponível no momento.",
      retriable: false,
    });
    this.name = "PagBankPayerTaxIdBlockedError";
  }
}

export interface PagBankClientOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

/**
 * Minimal HTTP client for PagBank Orders API (F3b-03).
 * - Native `fetch` + `AbortController` (default 5 s timeout, NO external SDK).
 * - Exactly 1 attempt per call; distinguishes retriable (timeout/network/5xx/429)
 *   from non-retriable (4xx/invalid payload) errors.
 * - Validates EVERY external response with Zod.
 * - NEVER logs token, Authorization header, customer PII, or raw Pix EMV (AC-5).
 */
export class PagBankClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly log: Logger;

  constructor(options: PagBankClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? PAGBANK_DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
    this.log = options.logger ?? defaultLogger;
  }

  async createOrderPix(
    body: PagBankCreateOrderPixRequestDto,
    idempotencyKey: string,
  ): Promise<PagBankOrderResponseDto> {
    const raw = await this.requestJson("POST", "/orders", "createOrderPix", {
      body,
      idempotencyKey,
    });
    const parsed = pagbankOrderResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.error(
        {
          provider: "pagbank",
          operation: "createOrderPix",
          issueCount: parsed.error.issues.length,
        },
        "PagBank response failed Zod validation",
      );
      throw new PagBankInvalidResponseError("createOrderPix");
    }
    return parsed.data;
  }

  async getOrder(orderId: string): Promise<PagBankOrderResponseDto> {
    const raw = await this.requestJson(
      "GET",
      `/orders/${encodeURIComponent(orderId)}`,
      "getOrder",
    );
    const parsed = pagbankOrderResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.error(
        {
          provider: "pagbank",
          operation: "getOrder",
          providerRef: orderId,
          issueCount: parsed.error.issues.length,
        },
        "PagBank response failed Zod validation",
      );
      throw new PagBankInvalidResponseError("getOrder");
    }
    return parsed.data;
  }

  async cancelCharge(
    chargeId: string,
    body: PagBankCancelChargeRequestDto,
    idempotencyKey: string,
  ): Promise<PagBankCancelChargeResponseDto> {
    const raw = await this.requestJson(
      "POST",
      `/charges/${encodeURIComponent(chargeId)}/cancel`,
      "cancelCharge",
      {
        body,
        idempotencyKey,
      },
    );
    const parsed = pagbankCancelChargeResponseSchema.safeParse(raw);
    if (!parsed.success) {
      this.log.error(
        {
          provider: "pagbank",
          operation: "cancelCharge",
          chargeId,
          issueCount: parsed.error.issues.length,
        },
        "PagBank response failed Zod validation",
      );
      throw new PagBankInvalidResponseError("cancelCharge");
    }
    return parsed.data;
  }

  private async requestJson(
    method: "GET" | "POST",
    path: string,
    operation: string,
    options?: {
      body?: unknown;
      idempotencyKey?: string;
    },
  ): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${this.token}`,
    };
    if (options?.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options?.idempotencyKey) {
      headers["x-idempotency-key"] = options.idempotencyKey;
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
              provider: "pagbank",
              operation,
              timeoutMs: this.timeoutMs,
              retriable: true,
            },
            "PagBank HTTP request timed out",
          );
          throw new PagBankTimeoutError(operation, this.timeoutMs);
        }
        this.log.warn(
          {
            provider: "pagbank",
            operation,
            retriable: true,
          },
          "PagBank HTTP network error",
        );
        throw new PagBankError({
          code: "PagBankNetworkError",
          message: `PagBank network error on ${operation}.`,
          retriable: true,
        });
      }

      try {
        rawText = await response.text();
      } catch (error) {
        if (isAbortError(error)) {
          this.log.warn(
            {
              provider: "pagbank",
              operation,
              timeoutMs: this.timeoutMs,
              retriable: true,
            },
            "PagBank HTTP body read timed out",
          );
          throw new PagBankTimeoutError(operation, this.timeoutMs);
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
      const parsedErr = pagbankErrorResponseSchema.safeParse(jsonBody);
      const firstCode = parsedErr.success
        ? parsedErr.data.error_messages?.[0]?.code
        : undefined;
      const providerErrorCode =
        firstCode !== undefined ? String(firstCode) : undefined;
      const retriable = response.status >= 500 || response.status === 429;

      this.log.warn(
        {
          provider: "pagbank",
          operation,
          httpStatus: response.status,
          providerErrorCode,
          retriable,
        },
        "PagBank HTTP error response",
      );

      throw new PagBankHttpError({
        operation,
        httpStatus: response.status,
        providerErrorCode,
      });
    }

    if (jsonBody === null) {
      this.log.error(
        {
          provider: "pagbank",
          operation,
          httpStatus: response.status,
        },
        "PagBank returned non-JSON success response",
      );
      throw new PagBankInvalidResponseError(operation);
    }

    return jsonBody;
  }
}
