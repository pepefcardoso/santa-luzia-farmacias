import type {
  PaymentEventMinimalPayload,
  PaymentProviderName,
  PaymentStatus,
} from "./dto";

export interface PaymentProviderCapabilities {
  readonly pix: boolean;
  readonly creditCard: boolean;
  readonly maxInstallments: number;
  readonly supportsPartialRefund: boolean;
}

export interface CreatePixInput {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly amountCents: number;
  readonly idempotencyKey: string;
  readonly expiresAt: Date;
}

export interface CreatePixResult {
  readonly providerRef: string;
  readonly status: PaymentStatus;
  readonly pixEmv: string;
  readonly pixExpiresAt: Date;
  readonly amountCents: number;
}

export interface CreateCardChargeInput {
  readonly orderId: string;
  readonly orderNumber: string;
  readonly amountCents: number;
  readonly installments: number;
  readonly cardToken: string;
  readonly idempotencyKey: string;
  readonly statementDescriptor?: string;
}

export interface CreateCardChargeResult {
  readonly providerRef: string;
  readonly status: PaymentStatus;
  readonly amountCents: number;
  readonly failureCode: string | null;
}

export interface ProviderPaymentSnapshot {
  readonly providerRef: string;
  readonly status: PaymentStatus;
  readonly amountCents: number;
  readonly currency: string;
  readonly paidAt: Date | null;
  readonly failureCode: string | null;
}

export interface ProviderRefundInput {
  readonly providerRef: string;
  readonly amountCents: number;
  readonly idempotencyKey: string;
  readonly reason: string;
}

export interface ProviderRefundResult {
  readonly providerRefundRef: string;
  readonly status: "pending" | "done" | "failed";
  readonly amountCents: number;
}

export type WebhookHeaders =
  | Headers
  | Readonly<Record<string, string | string[] | undefined>>;

export class ProviderMethodNotSupportedError extends Error {
  readonly code = "ProviderNotSupported" as const;

  constructor(provider: PaymentProviderName, method: string) {
    super(`Método "${method}" não suportado pelo provedor "${provider}".`);
    this.name = "ProviderMethodNotSupportedError";
  }
}

/**
 * Normalized payment gateway contract (ADR-004, F3b-01).
 * External provider DTOs NEVER cross this boundary — they live exclusively inside
 * `modules/payments/providers/<name>/`.
 */
export interface PaymentProvider {
  readonly name: PaymentProviderName;
  readonly capabilities: PaymentProviderCapabilities;

  createPix(input: CreatePixInput): Promise<CreatePixResult>;

  /** Signature reserved for Phase 3c (card tokenization). Throws ProviderMethodNotSupportedError in 3b. */
  createCardCharge(
    input: CreateCardChargeInput,
  ): Promise<CreateCardChargeResult>;

  /** Authoritative status check used after receiving any webhook trigger (AC-6). */
  getPayment(providerRef: string): Promise<ProviderPaymentSnapshot>;

  /** Executes refund at the provider (used in F3b-05). */
  refund(input: ProviderRefundInput): Promise<ProviderRefundResult>;

  /** Verifies authenticity of the raw HTTP webhook body BEFORE parsing (AC-5). */
  verifyWebhook(
    rawBody: string,
    headers: WebhookHeaders,
  ): Promise<boolean> | boolean;

  /** Parses an already-verified raw webhook body into the minimal normalized payload (AC-10). */
  parseWebhook(rawBody: string): PaymentEventMinimalPayload;
}
