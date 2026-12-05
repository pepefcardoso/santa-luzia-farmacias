import { z } from "zod";

/**
 * External PagBank Orders API wire DTOs & Zod schemas (F3b-03).
 * Official docs consulted on 2026-12-05:
 * - https://developer.pagbank.com.br/reference/criar-pedido
 * - https://developer.pagbank.com.br/reference/consultar-pedido
 * - https://developer.pagbank.com.br/reference/objeto-charge
 * - https://developer.pagbank.com.br/reference/cancelar-pagamento
 * - https://developer.pagbank.com.br/reference/webhooks
 *
 * Strictly encapsulated inside `modules/payments/providers/pagbank/` (AGENTS.md, F3b-01 AC-9).
 */

export const pagbankAmountSummarySchema = z.object({
  total: z.number().int().nonnegative().optional(),
  paid: z.number().int().nonnegative().default(0),
  refunded: z.number().int().nonnegative().default(0),
});

export const pagbankAmountSchema = z.object({
  value: z.number().int().nonnegative(),
  currency: z.string().trim().min(3).max(8).default("BRL"),
  summary: pagbankAmountSummarySchema.optional(),
});

export const pagbankPaymentResponseSchema = z.object({
  code: z.string().trim().min(1).max(64).optional(),
  message: z.string().trim().max(255).optional(),
});

export const pagbankPaymentMethodSchema = z.object({
  type: z.string().trim().min(1).max(40),
});

export const pagbankChargeSchema = z.object({
  id: z.string().trim().min(1).max(160),
  reference_id: z.string().trim().max(160).optional(),
  status: z.string().trim().min(1).max(64),
  created_at: z.string().trim().min(1).optional(),
  paid_at: z.string().trim().min(1).optional(),
  amount: pagbankAmountSchema,
  payment_response: pagbankPaymentResponseSchema.optional(),
  payment_method: pagbankPaymentMethodSchema.optional(),
});

export const pagbankQrCodeSchema = z.object({
  id: z.string().trim().min(1).max(160),
  expiration_date: z.string().trim().min(1).optional(),
  amount: z.object({
    value: z.number().int().nonnegative(),
  }),
  text: z.string().trim().min(1),
  arrangements: z.array(z.string().trim().min(1)).optional(),
});

/**
 * Validated PagBank Order response (POST /orders, GET /orders/{order_id}, and Orders webhook).
 * Intentionally omits `customer` and `shipping` so PII is stripped at the boundary.
 */
export const pagbankOrderResponseSchema = z.object({
  id: z.string().trim().min(1).max(160),
  reference_id: z.string().trim().max(160).optional(),
  created_at: z.string().trim().min(1).optional(),
  qr_codes: z.array(pagbankQrCodeSchema).optional(),
  charges: z.array(pagbankChargeSchema).optional(),
});

export const pagbankCancelChargeResponseSchema = z.object({
  id: z.string().trim().min(1).max(160),
  reference_id: z.string().trim().max(160).optional(),
  status: z.string().trim().min(1).max(64),
  amount: pagbankAmountSchema,
});

export const pagbankErrorResponseSchema = z.object({
  error_messages: z
    .array(
      z.object({
        code: z.union([z.string(), z.number()]).optional(),
        description: z.string().optional(),
        parameter_name: z.string().optional(),
      }),
    )
    .optional(),
});

export type PagBankChargeDto = z.infer<typeof pagbankChargeSchema>;
export type PagBankQrCodeDto = z.infer<typeof pagbankQrCodeSchema>;
export type PagBankOrderResponseDto = z.infer<
  typeof pagbankOrderResponseSchema
>;
export type PagBankCancelChargeResponseDto = z.infer<
  typeof pagbankCancelChargeResponseSchema
>;

/**
 * Minimal payer fields required by PagBank `POST /orders` (`required: ["customer"]`,
 * `customer.required: ["tax_id"]`).
 */
export interface PagBankCustomerDto {
  readonly name: string;
  readonly email: string;
  readonly tax_id: string;
}

export interface PagBankCreateOrderPixRequestDto {
  readonly reference_id: string;
  readonly customer: PagBankCustomerDto;
  readonly items: readonly {
    readonly reference_id: string;
    readonly name: string;
    readonly quantity: number;
    readonly unit_amount: number;
  }[];
  readonly qr_codes: readonly {
    readonly amount: {
      readonly value: number;
    };
    readonly expiration_date: string;
    readonly arrangements?: readonly ["PIX"];
  }[];
  readonly notification_urls: readonly [string];
}

export interface PagBankCancelChargeRequestDto {
  readonly amount: {
    readonly value: number;
  };
}
