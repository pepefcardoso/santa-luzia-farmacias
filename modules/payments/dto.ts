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

export const processPaymentEventJobPayloadSchema = z
  .object({
    paymentEventId: z.uuid(),
  })
  .strict();

export type ProcessPaymentEventJobPayload = z.infer<
  typeof processPaymentEventJobPayloadSchema
>;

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
  reason: string;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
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
  | "Conflict";

export interface PaymentError {
  code: PaymentErrorCode;
  message: string;
  httpStatus?: number;
}

const FORBIDDEN_PAYMENT_SECRET_KEY_TOKENS = new Set([
  "pan",
  "cvv",
  "cvc",
  "cardnumber",
  "card_number",
  "cardtoken",
  "card_token",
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
  computeEffectivePixExpiresAt,
  computeRemainingSeconds,
  formatCountdown,
} from "./pix-helpers";
