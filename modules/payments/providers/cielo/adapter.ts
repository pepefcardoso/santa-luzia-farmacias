import "server-only";
import type { Logger } from "pino";
import { systemClock, type Clock } from "@/lib/time";
import type { PaymentEventMinimalPayload } from "../../dto";
import {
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
  CIELO_DEFAULT_TIMEOUT_MS,
  CieloClient,
  CieloInvalidResponseError,
} from "./client";
import { cieloNotificationSchema, type CieloPixProviderCode } from "./dto";
import {
  computeCieloQrCodeExpirationSeconds,
  deriveCieloMerchantOrderId,
  mapCieloCardSaleToOutcome,
  mapCieloNotificationToMinimalPayload,
  mapCieloSaleToSnapshot,
  mapCieloVoidStatusToRefundStatus,
  sanitizeCieloSoftDescriptor,
} from "./mapper";

export interface CieloPaymentProviderOptions {
  readonly apiUrl: string;
  readonly queryUrl: string;
  readonly merchantId: string;
  readonly merchantKey: string;
  /**
   * Cielo Pix provider code: `"Cielo2"` (production, required since 2025-09-01)
   * or `"Cielo"` (sandbox, where `Cielo2` is not yet enabled per Cielo docs).
   */
  readonly pixProvider?: CieloPixProviderCode;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly clock?: Clock;
  readonly logger?: Logger;
}

/**
 * Cielo E-commerce API 3.0 adapter for Pix (F3b-04, ADR-004).
 *
 * Key design choices (verified against docs.cielo.com.br on 2026-12-05):
 * - Cielo Pix does NOT require CPF/CNPJ (`Customer.Identity`/`IdentityType` are optional);
 *   `createPix` sends zero customer PII (`Customer.Name` uses only the non-PII order label).
 * - Idempotency: Cielo `POST /1/sales` does not deduplicate by `MerchantOrderId`, so
 *   `createPix` queries `GET /1/sales?merchantOrderId=...` first and reuses any existing sale.
 * - Notifications ("Post de Notificação"): Cielo does not cryptographically sign webhooks.
 *   `verifyWebhook` ONLY validates structural format (`PaymentId` UUID + `ChangeType` 1..6)
 *   and accepts it as an unauthenticated hint; authoritative state ALWAYS comes from `getPayment`.
 */
export class CieloPaymentProvider implements PaymentProvider {
  readonly name = "cielo" as const;
  readonly capabilities: PaymentProviderCapabilities = Object.freeze({
    pix: true,
    creditCard: true,
    maxInstallments: 12,
    supportsPartialRefund: true,
  });

  private readonly client: CieloClient;
  private readonly pixProvider: CieloPixProviderCode;
  private readonly clock: Clock;

  constructor(options: CieloPaymentProviderOptions) {
    this.pixProvider = options.pixProvider ?? "Cielo2";
    this.clock = options.clock ?? systemClock;
    this.client = new CieloClient({
      apiUrl: options.apiUrl,
      queryUrl: options.queryUrl,
      merchantId: options.merchantId,
      merchantKey: options.merchantKey,
      timeoutMs: options.timeoutMs ?? CIELO_DEFAULT_TIMEOUT_MS,
      fetchFn: options.fetchFn,
      logger: options.logger,
    });
  }

  async createPix(input: CreatePixInput): Promise<CreatePixResult> {
    const now = this.clock.now();
    const merchantOrderId = deriveCieloMerchantOrderId(input.idempotencyKey);

    // Idempotency guard: Cielo POST /1/sales does not deduplicate by MerchantOrderId,
    // so check Query API first and reuse an existing Pix sale if already created.
    const existingList =
      await this.client.findSalesByMerchantOrderId(merchantOrderId);
    const existingPaymentId = existingList?.Payments[0]?.PaymentId;
    if (existingPaymentId) {
      const existingSale =
        await this.client.getSaleByPaymentId(existingPaymentId);
      if (existingSale.Payment.QrCodeString) {
        const snapshot = mapCieloSaleToSnapshot(existingSale, now);
        return {
          providerRef: existingSale.Payment.PaymentId,
          status: snapshot.status,
          pixEmv: existingSale.Payment.QrCodeString,
          pixExpiresAt: input.expiresAt,
          amountCents: existingSale.Payment.Amount,
        };
      }
    }

    const expirationSeconds = computeCieloQrCodeExpirationSeconds(
      input.expiresAt,
      now,
    );

    const sale = await this.client.createPixSale(
      {
        MerchantOrderId: merchantOrderId,
        Customer: {
          Name: `Pedido ${input.orderNumber}`,
        },
        Payment: {
          Type: "Pix",
          Provider: this.pixProvider,
          Amount: input.amountCents,
          QrCode: {
            Expiration: expirationSeconds,
          },
        },
      },
      merchantOrderId,
    );

    const qrCodeString = sale.Payment.QrCodeString;
    if (!qrCodeString) {
      throw new CieloInvalidResponseError("createPixSale");
    }

    const snapshot = mapCieloSaleToSnapshot(sale, now);
    const effectiveExpiresAt = new Date(
      now.getTime() + expirationSeconds * 1_000,
    );

    return {
      providerRef: sale.Payment.PaymentId,
      status: snapshot.status,
      pixEmv: qrCodeString,
      pixExpiresAt:
        effectiveExpiresAt.getTime() < input.expiresAt.getTime()
          ? effectiveExpiresAt
          : input.expiresAt,
      amountCents: sale.Payment.Amount,
    };
  }

  /**
   * Creates a credit card charge with immediate capture (`Capture: true`) and merchant-borne
   * interest-free installments (`Interest: "ByMerchant"`) using an opaque Silent Order Post
   * `PaymentToken` (F3c-03, ADR-004).
   *
   * - Sends ZERO customer PII (`Customer.Name = "Pedido <orderNumber>"`; no CPF/email/address).
   * - Idempotent by deterministic `MerchantOrderId` (pre-checks Query API before creating).
   * - Validates and sanitizes `SoftDescriptor` (<= 13 alphanumeric chars per Cielo docs).
   */
  async createCardCharge(
    input: CreateCardChargeInput,
  ): Promise<CreateCardChargeResult> {
    const merchantOrderId = deriveCieloMerchantOrderId(input.idempotencyKey);

    // Idempotency guard: Cielo POST /1/sales does not deduplicate by MerchantOrderId,
    // so check Query API first and return any existing sale created for this attempt.
    const existingList =
      await this.client.findSalesByMerchantOrderId(merchantOrderId);
    const existingPaymentId = existingList?.Payments[0]?.PaymentId;
    if (existingPaymentId) {
      const existingSale =
        await this.client.getSaleByPaymentId(existingPaymentId);
      return mapCieloCardSaleToOutcome(existingSale);
    }

    const softDescriptor = sanitizeCieloSoftDescriptor(
      input.statementDescriptor,
    );

    const sale = await this.client.createCreditCardSale(
      {
        MerchantOrderId: merchantOrderId,
        Customer: {
          Name: `Pedido ${input.orderNumber}`,
        },
        Payment: {
          Type: "CreditCard",
          Amount: input.amountCents,
          Installments: input.installments,
          Interest: "ByMerchant",
          Capture: true,
          ...(softDescriptor ? { SoftDescriptor: softDescriptor } : {}),
          CreditCard: {
            PaymentToken: input.cardToken,
          },
        },
      },
      merchantOrderId,
    );

    return mapCieloCardSaleToOutcome(sale);
  }

  async getPayment(providerRef: string): Promise<ProviderPaymentSnapshot> {
    const sale = await this.client.getSaleByPaymentId(providerRef);
    return mapCieloSaleToSnapshot(sale, this.clock.now());
  }

  async refund(input: ProviderRefundInput): Promise<ProviderRefundResult> {
    const requestId = deriveCieloMerchantOrderId(input.idempotencyKey);
    const voided = await this.client.voidSale(
      input.providerRef,
      input.amountCents,
      requestId,
    );

    const refundStatus = mapCieloVoidStatusToRefundStatus(voided);

    const providerRefundRef =
      voided.AuthorizationCode ??
      voided.Tid ??
      voided.ProofOfSale ??
      `cielo-void:${input.providerRef}:${requestId}`;

    return {
      providerRefundRef,
      status: refundStatus,
      amountCents: input.amountCents,
    };
  }

  /**
   * Cielo "Post de Notificação" has NO cryptographic signature.
   * This method validates ONLY structural format (`PaymentId` UUID + `ChangeType` 1..6)
   * and accepts it strictly as an unauthenticated hint — NEVER claiming authenticity.
   * The trust boundary is `getPayment(PaymentId)`.
   */
  verifyWebhook(rawBody: string, _headers: WebhookHeaders): boolean {
    void _headers;
    if (!rawBody || rawBody.trim().length === 0) {
      return false;
    }
    try {
      const json: unknown = JSON.parse(rawBody);
      return cieloNotificationSchema.safeParse(json).success;
    } catch {
      return false;
    }
  }

  parseWebhook(rawBody: string): PaymentEventMinimalPayload {
    const json: unknown = JSON.parse(rawBody);
    const notification = cieloNotificationSchema.parse(json);
    return mapCieloNotificationToMinimalPayload(notification, this.clock.now());
  }
}
