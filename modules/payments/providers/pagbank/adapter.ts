import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Logger } from "pino";
import { systemClock, type Clock } from "@/lib/time";
import type { PaymentEventMinimalPayload } from "../../dto";
import {
  ProviderMethodNotSupportedError,
  type CreateCardChargeInput,
  type CreateCardChargeResult,
  type CreatePixInput,
  type CreatePixResult,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type ProviderPaymentSnapshot,
  type ProviderRefundInput,
  type ProviderRefundResult,
  type WebhookHeaders,
} from "../../provider";
import {
  PAGBANK_DEFAULT_TIMEOUT_MS,
  PagBankClient,
  PagBankError,
  PagBankInvalidResponseError,
  PagBankPayerTaxIdBlockedError,
} from "./client";
import {
  pagbankOrderResponseSchema,
  type PagBankCustomerDto,
} from "./dto";
import {
  findPaidChargeId,
  formatPagBankExpirationDate,
  mapPagBankChargeStatus,
  mapPagBankOrderToSnapshot,
  mapPagBankWebhookToMinimalPayload,
  parseIsoDateOrNull,
} from "./mapper";

export const PAGBANK_WEBHOOK_SIGNATURE_HEADER = "x-authenticity-token";

function getHeaderValue(
  headers: WebhookHeaders,
  name: string,
): string | null {
  const lower = name.toLowerCase();
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(lower);
  }
  const record = headers as Readonly<
    Record<string, string | string[] | undefined>
  >;
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return v[0] ?? null;
      return v ?? null;
    }
  }
  return null;
}

/**
 * Computes PagBank's official Orders API webhook authenticity token:
 * `SHA-256(token + "-" + rawBody)` in lowercase hex.
 * Source: https://developer.pagbank.com.br/reference/confirmar-autenticidade-da-notificacao
 */
export function computePagBankAuthenticityToken(
  rawBody: string,
  token: string,
): string {
  return createHash("sha256")
    .update(`${token}-${rawBody}`, "utf8")
    .digest("hex");
}

export interface PagBankPaymentProviderOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly appUrl: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly clock?: Clock;
  readonly logger?: Logger;
  /**
   * Optional resolver for LGPD-consented payer customer data (`name`, `email`, `tax_id`).
   * NOT wired in production/registry while the LGPD decision on collecting CPF/CNPJ for
   * PagBank Pix is pending — leaving `createPix` blocked with `PagBankPayerTaxIdBlockedError`.
   */
  readonly resolvePayer?: (input: CreatePixInput) => PagBankCustomerDto | null;
}

/**
 * PagBank Orders API adapter for Pix (F3b-03, ADR-004).
 * Uses ONLY the Orders API (`POST /orders`, `GET /orders/{id}`, `POST /charges/{id}/cancel`).
 */
export class PagBankPaymentProvider implements PaymentProvider {
  readonly name = "pagbank" as const;
  readonly capabilities: PaymentProviderCapabilities = Object.freeze({
    pix: true,
    creditCard: false,
    maxInstallments: 1,
    supportsPartialRefund: true,
  });

  private readonly client: PagBankClient;
  private readonly token: string;
  private readonly notificationUrl: string;
  private readonly clock: Clock;
  private readonly resolvePayer?: (
    input: CreatePixInput,
  ) => PagBankCustomerDto | null;

  constructor(options: PagBankPaymentProviderOptions) {
    this.token = options.token;
    this.clock = options.clock ?? systemClock;
    this.resolvePayer = options.resolvePayer;
    const normalizedAppUrl = options.appUrl.replace(/\/+$/, "");
    this.notificationUrl = `${normalizedAppUrl}/api/webhooks/pagbank`;
    this.client = new PagBankClient({
      baseUrl: options.baseUrl,
      token: options.token,
      timeoutMs: options.timeoutMs ?? PAGBANK_DEFAULT_TIMEOUT_MS,
      fetchFn: options.fetchFn,
      logger: options.logger,
    });
  }

  async createPix(input: CreatePixInput): Promise<CreatePixResult> {
    const customer = this.resolvePayer?.(input) ?? null;
    if (!customer) {
      throw new PagBankPayerTaxIdBlockedError();
    }

    const order = await this.client.createOrderPix(
      {
        reference_id: input.idempotencyKey,
        customer,
        items: [
          {
            reference_id: input.orderNumber,
            name: `Pedido ${input.orderNumber}`,
            quantity: 1,
            unit_amount: input.amountCents,
          },
        ],
        qr_codes: [
          {
            amount: {
              value: input.amountCents,
            },
            expiration_date: formatPagBankExpirationDate(input.expiresAt),
            arrangements: ["PIX"],
          },
        ],
        notification_urls: [this.notificationUrl],
      },
      input.idempotencyKey,
    );

    const qr = order.qr_codes?.[0];
    if (!qr || !qr.text) {
      throw new PagBankInvalidResponseError("createOrderPix");
    }

    const pixExpiresAt =
      parseIsoDateOrNull(qr.expiration_date) ?? input.expiresAt;
    const snapshot = mapPagBankOrderToSnapshot(order, this.clock.now());

    return {
      providerRef: order.id,
      status: snapshot.status,
      pixEmv: qr.text,
      pixExpiresAt,
      amountCents: qr.amount.value,
    };
  }

  async createCardCharge(
    _input: CreateCardChargeInput,
  ): Promise<CreateCardChargeResult> {
    void _input;
    throw new ProviderMethodNotSupportedError("pagbank", "createCardCharge");
  }

  async getPayment(providerRef: string): Promise<ProviderPaymentSnapshot> {
    const order = await this.client.getOrder(providerRef);
    return mapPagBankOrderToSnapshot(order, this.clock.now());
  }

  async refund(input: ProviderRefundInput): Promise<ProviderRefundResult> {
    const order = await this.client.getOrder(input.providerRef);
    const chargeId = findPaidChargeId(order);
    if (!chargeId) {
      throw new PagBankError({
        code: "PagBankChargeNotFound",
        message: `No PAID charge found on PagBank order ${input.providerRef} for refund.`,
        userMessage:
          "Não foi possível localizar a cobrança paga para estorno no PagBank.",
        retriable: false,
      });
    }

    const canceled = await this.client.cancelCharge(
      chargeId,
      {
        amount: {
          value: input.amountCents,
        },
      },
      input.idempotencyKey,
    );

    const mappedStatus = mapPagBankChargeStatus({
      id: canceled.id,
      reference_id: canceled.reference_id,
      status: canceled.status,
      amount: canceled.amount,
    });

    const refundStatus: ProviderRefundResult["status"] =
      mappedStatus === "CANCELLED" ||
      mappedStatus === "REFUNDED" ||
      mappedStatus === "PARTIALLY_REFUNDED"
        ? "done"
        : mappedStatus === "FAILED"
          ? "failed"
          : "pending";

    return {
      providerRefundRef: canceled.id,
      status: refundStatus,
      amountCents: input.amountCents,
    };
  }

  verifyWebhook(rawBody: string, headers: WebhookHeaders): boolean {
    const provided = getHeaderValue(headers, PAGBANK_WEBHOOK_SIGNATURE_HEADER);
    if (!provided || !/^[0-9a-f]{64}$/i.test(provided.trim())) {
      return false;
    }

    const expected = computePagBankAuthenticityToken(rawBody, this.token);
    const a = Buffer.from(provided.trim().toLowerCase(), "hex");
    const b = Buffer.from(expected, "hex");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  parseWebhook(rawBody: string): PaymentEventMinimalPayload {
    const json: unknown = JSON.parse(rawBody);
    const order = pagbankOrderResponseSchema.parse(json);
    return mapPagBankWebhookToMinimalPayload(order, this.clock.now());
  }
}
