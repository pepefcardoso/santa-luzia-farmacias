import { z } from "zod";
import type {
  PaymentEventMinimalPayload,
  PaymentMethod,
  PaymentProviderName,
  PaymentStatus,
  RefundStatus,
} from "./schema";

export type {
  PaymentEventMinimalPayload,
  PaymentMethod,
  PaymentProviderName,
  PaymentStatus,
  RefundStatus,
};

export const PAYMENT_PROVIDER_NAMES = ["pagbank", "cielo", "fake"] as const;
export const PAYMENT_METHODS = ["pix", "credit_card"] as const;
export const PAYMENT_STATUS_VALUES = [
  "PENDING",
  "IN_REVIEW",
  "PAID",
  "FAILED",
  "EXPIRED",
  "CANCELLED",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
] as const;

export const paymentProviderNameSchema = z.enum(PAYMENT_PROVIDER_NAMES);
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);
export const paymentStatusSchema = z.enum(PAYMENT_STATUS_VALUES);

export const createPixPaymentInputSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  /**
   * Optional idempotency key (`order:<orderId>:pix:<n>`).
   * When omitted, generated deterministically from the next attempt sequence for the order.
   */
  idempotencyKey: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(
      /^order:[0-9a-f-]+:pix:[A-Za-z0-9_-]+$/,
      "Chave de idempotência deve seguir o padrão order:<id>:pix:<n>.",
    )
    .optional(),
});

export type CreatePixPaymentInput = z.infer<typeof createPixPaymentInputSchema>;

/** Generic customer-facing card decline message (F3c-01 AC-3: never expose issuer/acquirer reason). */
export const CARD_DECLINED_GENERIC_MESSAGE =
  "Pagamento não autorizado. Confira os dados ou use outro cartão";

export const CARD_MAX_FAILED_ATTEMPTS = 3;
export const CARD_LOCKOUT_WINDOW_MS = 30 * 60_000;

/**
 * Strict input schema for `startCardPayment` (F3c-01 AC-2, AC-5, AC-7).
 * `.strict()` rejects any unexpected keys (e.g. PAN, CVV, expiry, holderName, tampered amountCents).
 */
export const startCardPaymentInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    token: z
      .string()
      .trim()
      .min(8, "Token de cartão inválido.")
      .max(256, "Token de cartão inválido."),
    installments: z
      .number()
      .int("Número de parcelas inválido.")
      .min(1, "Selecione pelo menos 1 parcela.")
      .max(12, "Número de parcelas excede o limite permitido."),
    attemptId: z
      .uuid("Identificador da tentativa inválido.")
      .optional(),
  })
  .strict();

export type StartCardPaymentInput = z.infer<typeof startCardPaymentInputSchema>;

/**
 * Result returned by client-side `CardCapture` components (F3c-01 0.4b).
 * Contains ONLY an opaque provider token and optional non-sensitive display metadata.
 */
export interface CardCaptureTokenResult {
  readonly token: string;
  readonly brand?: string;
  readonly last4?: string;
}

export const CIELO_SOP_PROVIDERS = ["braspag", "cielo"] as const;
export type CieloSopProvider = (typeof CIELO_SOP_PROVIDERS)[number];
export const cieloSopProviderSchema = z.enum(CIELO_SOP_PROVIDERS);

export interface CieloSopClientConfig {
  readonly environment: "sandbox" | "production";
  readonly provider: CieloSopProvider;
  readonly accessToken: string | null;
  readonly accessTokenTtlSeconds?: number | null;
}

export interface CardCaptureProps {
  readonly disabled?: boolean;
  readonly submitting?: boolean;
  readonly cieloSop?: CieloSopClientConfig;
  readonly onTokenReady: (result: CardCaptureTokenResult) => void;
  readonly onError?: (message: string) => void;
  readonly onSwitchToPix?: () => void;
}

export interface StartCardPaymentResultDto {
  payment: PaymentDto;
  /** Generic customer-facing message when FAILED, or null otherwise. */
  customerMessage: string | null;
  /** Set when this attempt triggered the 30-min lockout (never exposes internal count). */
  lockedUntilIso: string | null;
}

export interface CardPaymentConfigDto {
  enabled: boolean;
  provider: PaymentProviderName | null;
  maxInstallments: number;
  minInstallmentCents: number;
  installments: import("./installments").InstallmentOption[];
  lockedUntilIso: string | null;
  cieloSop?: CieloSopClientConfig;
}

export const paymentEventMinimalPayloadSchema = z
  .object({
    eventId: z.string().trim().min(1).max(160),
    providerRef: z.string().trim().min(1).max(160),
    status: paymentStatusSchema,
    amountCents: z.number().int().nonnegative(),
    currency: z.string().trim().min(3).max(8).default("BRL"),
    occurredAt: z.iso.datetime(),
  })
  .strict();

export const PROCESS_PAYMENT_EVENT_JOB_NAME = "payments.process_event";
export const EXPIRE_PIX_PAYMENTS_JOB_NAME = "payments.expire_pix";
export const RECONCILE_PAYMENTS_JOB_NAME = "payments.reconcile";
export const PROCESS_REFUND_JOB_NAME = "payments.process_refund";

export const processPaymentEventJobPayloadSchema = z
  .object({
    paymentEventId: z.uuid(),
  })
  .strict();

export type ProcessPaymentEventJobPayload = z.infer<
  typeof processPaymentEventJobPayloadSchema
>;

export const processRefundJobPayloadSchema = z
  .object({
    refundId: z.uuid(),
  })
  .strict();

export type ProcessRefundJobPayload = z.infer<
  typeof processRefundJobPayloadSchema
>;

export const requestRefundInputSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  amountCents: z
    .number()
    .int("O valor do reembolso deve ser um número inteiro em centavos.")
    .positive("O valor do reembolso deve ser maior que zero."),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo do reembolso (mínimo 3 caracteres).")
    .max(200, "Motivo do reembolso muito longo."),
  paymentId: z.uuid("Pagamento inválido.").optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

export type RequestRefundInput = z.infer<typeof requestRefundInputSchema>;

export const retryRefundInputSchema = z.object({
  refundId: z.uuid("Reembolso inválido."),
});

export type RetryRefundInput = z.infer<typeof retryRefundInputSchema>;

export const listPaymentPendenciesInputSchema = z.object({
  unitId: z.uuid("Unidade inválida.").optional(),
});

export type ListPaymentPendenciesInput = z.infer<
  typeof listPaymentPendenciesInputSchema
>;

export const PAYMENT_STATUS_LABELS_PT: Readonly<Record<PaymentStatus, string>> = {
  PENDING: "Aguardando pagamento",
  IN_REVIEW: "Em análise",
  PAID: "Pago",
  FAILED: "Falhou",
  EXPIRED: "Expirado",
  CANCELLED: "Cancelado",
  PARTIALLY_REFUNDED: "Reembolsado parcialmente",
  REFUNDED: "Reembolsado",
};

export const REFUND_STATUS_LABELS_PT: Readonly<Record<RefundStatus, string>> = {
  requested: "Solicitado",
  pending: "Em processamento",
  done: "Concluído",
  failed: "Falhou",
};

export const PAYMENT_PROVIDER_LABELS_PT: Readonly<
  Record<PaymentProviderName, string>
> = {
  pagbank: "PagBank",
  cielo: "Cielo",
  fake: "Simulador (teste)",
};

export const PAYMENT_METHOD_LABELS_PT: Readonly<Record<PaymentMethod, string>> = {
  pix: "Pix",
  credit_card: "Cartão de crédito",
};

export interface PaymentDto {
  id: string;
  orderId: string;
  provider: PaymentProviderName;
  method: PaymentMethod;
  status: PaymentStatus;
  amountCents: number;
  installments: number;
  providerRef: string;
  pixEmv: string | null;
  pixExpiresAt: string | null;
  failureCode: string | null;
  needsReview: boolean;
  reviewReason: string | null;
  idempotencyKey: string;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RefundDto {
  id: string;
  paymentId: string;
  orderId: string;
  amountCents: number;
  status: RefundStatus;
  providerRef: string | null;
  idempotencyKey: string | null;
  failureCode: string | null;
  attempts: number;
  reason: string;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrderPaymentsPanelDto {
  orderId: string;
  payments: PaymentDto[];
  refunds: Array<
    RefundDto & {
      canRetry: boolean;
    }
  >;
  paidTotalCents: number;
  refundedDoneCents: number;
  refundPendingCents: number;
  refundableBalanceCents: number;
  canRequestRefund: boolean;
}

export interface PaymentPendencyRefundItemDto {
  id: string;
  paymentId: string;
  orderId: string;
  orderNumber: string;
  unitId: string;
  unitName: string;
  provider: PaymentProviderName;
  amountCents: number;
  status: RefundStatus;
  reason: string;
  failureCode: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  canRetry: boolean;
}

export interface PaymentPendencyReviewItemDto {
  id: string;
  orderId: string;
  orderNumber: string;
  unitId: string;
  unitName: string;
  provider: PaymentProviderName;
  method: PaymentMethod;
  status: PaymentStatus;
  amountCents: number;
  reviewReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentPendenciesDto {
  stuckRequestedRefunds: PaymentPendencyRefundItemDto[];
  failedRefunds: PaymentPendencyRefundItemDto[];
  needsReviewPayments: PaymentPendencyReviewItemDto[];
  generatedAt: string;
}

export interface ReconcilePaymentsResultDto {
  checkedCount: number;
  updatedCount: number;
  paidCount: number;
  errorCount: number;
}

export interface ExpirePixPaymentsResultDto {
  expiredCount: number;
  paidCount: number;
  updatedCount: number;
  errorCount: number;
  paymentIds: string[];
}

export interface ProcessRefundResultDto {
  refundId: string;
  outcome:
    | "not_found"
    | "already_done"
    | "already_failed"
    | "done"
    | "pending"
    | "failed";
  providerRefundRef: string | null;
}

export interface PaymentStatusDto {
  paymentId: string;
  orderId: string;
  provider: PaymentProviderName;
  method: PaymentMethod;
  status: PaymentStatus;
  amountCents: number;
  pixEmv: string | null;
  pixExpiresAt: string | null;
  paidAt: string | null;
  needsReview: boolean;
}

export interface HandleProviderEventResultDto {
  accepted: boolean;
  duplicate: boolean;
  paymentEventId: string | null;
}

export interface ProcessPaymentEventResultDto {
  paymentEventId: string;
  outcome:
    | "not_found"
    | "already_processed"
    | "payment_not_found"
    | "unchanged"
    | "terminal_ignored"
    | "invalid_transition_ignored"
    | "updated"
    | "paid"
    | "needs_review"
    | "refund_requested";
  paymentId: string | null;
  previousStatus: PaymentStatus | null;
  currentStatus: PaymentStatus | null;
  refundId: string | null;
}

export interface ProviderCredentialsStatusDto {
  pagbank: boolean;
  cielo: boolean;
  fake: boolean;
  isProduction: boolean;
}

export type PaymentErrorCode =
  | "ValidationError"
  | "Forbidden"
  | "NotFound"
  | "InvalidState"
  | "PendingPixExists"
  | "PaymentMethodDisabled"
  | "ProviderNotConfigured"
  | "ProviderNotSupported"
  | "ProviderError"
  | "InvalidSignature"
  | "InvalidPayload"
  | "UnknownProvider"
  | "PayloadTooLarge"
  | "Conflict"
  | "CardAttemptsLocked"
  | "RateLimited"
  | "TokenReused"
  | "InvalidInstallments";

export interface PaymentError {
  code: PaymentErrorCode;
  message: string;
  httpStatus?: number;
  retryAfterIso?: string;
  retryAfterSeconds?: number;
}

const FORBIDDEN_PAYMENT_SECRET_KEY_TOKENS = new Set([
  "pan",
  "cvv",
  "cvc",
  "cardnumber",
  "card_number",
  "cardtoken",
  "card_token",
  "paymenttoken",
  "payment_token",
  "accesstoken",
  "access_token",
  "clientsecret",
  "client_secret",
  "securitycode",
  "security_code",
  "expiry",
  "expirymonth",
  "expiryyear",
  "secret",
  "token",
  "apikey",
  "api_key",
  "merchantkey",
  "merchant_key",
  "password",
  "authorization",
]);

// Matches 13-19 consecutive digits (with optional spaces/dashes) that look like a PAN
const POSSIBLE_PAN_REGEX = /\b(?:\d[ -]*?){13,19}\b/;

/**
 * Guards against persisting or logging PAN, CVV, card tokens, or provider secrets (AC-10).
 */
export function assertNoPaymentSensitiveData(
  value: unknown,
  path = "payload",
  depth = 0,
): void {
  if (value === null || value === undefined || depth > 10) return;

  if (typeof value === "string") {
    const digitsOnly = value.replace(/[^0-9]/g, "");
    if (
      digitsOnly.length >= 13 &&
      digitsOnly.length <= 19 &&
      POSSIBLE_PAN_REGEX.test(value)
    ) {
      throw new Error(
        `Dados sensíveis de cartão detectados em "${path}" (possível PAN).`,
      );
    }
    return;
  }

  if (typeof value !== "object") return;

  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoPaymentSensitiveData(item, path, depth + 1);
    }
    return;
  }

  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const normalized = k.toLowerCase();
    const parts = k
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    if (
      FORBIDDEN_PAYMENT_SECRET_KEY_TOKENS.has(normalized) ||
      parts.some((p) => FORBIDDEN_PAYMENT_SECRET_KEY_TOKENS.has(p))
    ) {
      throw new Error(
        `Chave sensível de pagamento proibida ("${k}") em "${path}".`,
      );
    }
    assertNoPaymentSensitiveData(v, `${path}.${k}`, depth + 1);
  }
}

export {
  computeInstallments,
  isValidInstallmentCount,
  type InstallmentOption,
} from "./installments";

export {
  computeEffectivePixExpiresAt,
  computeRemainingSeconds,
  formatCountdown,
} from "./pix-helpers";

export {
  computeDoneRefundedCents,
  computePendingRefundedCents,
  computeReconcileBackoffMs,
  computeRefundableBalanceCents,
  DEFAULT_RECONCILE_MIN_AGE_MS,
  isPaymentDueForReconcile,
  selectPaymentsDueForReconcile,
  STUCK_REFUND_THRESHOLD_MS,
} from "./refund-helpers";
