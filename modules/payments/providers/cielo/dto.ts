import { z } from "zod";

/**
 * External Cielo E-commerce API 3.0 (Pix) DTOs and Zod schemas (F3b-04).
 *
 * Official documentation consulted (2026-12-05):
 * - https://docs.cielo.com.br/ecommerce-cielo/docs/pix
 * - https://docs.cielo.com.br/ecommerce-cielo/docs/pix-cielo
 * - https://docs.cielo.com.br/ecommerce-cielo/reference/cielo2-gerar-qr-code-pix
 * - https://docs.cielo.com.br/ecommerce-cielo/reference/consulta-cielo2
 * - https://docs.cielo.com.br/ecommerce-cielo/reference/consulta-merchantorderid-api
 * - https://docs.cielo.com.br/ecommerce-cielo/reference/devolucao-cielo2
 * - https://docs.cielo.com.br/ecommerce-cielo/docs/webhook
 *
 * STRICT BOUNDARY: These types MUST NEVER be imported outside `modules/payments/providers/**`.
 */

export type CieloPixProviderCode = "Cielo2" | "Cielo";

export interface CieloCreatePixRequestDto {
  readonly MerchantOrderId: string;
  readonly Customer: {
    readonly Name: string;
  };
  readonly Payment: {
    readonly Type: "Pix";
    readonly Provider: CieloPixProviderCode;
    readonly Amount: number;
    readonly QrCode: {
      readonly Expiration: number;
    };
  };
}

export const cieloSalePaymentSchema = z.object({
  PaymentId: z.uuid(),
  Type: z.string().min(1),
  Provider: z.string().optional(),
  Amount: z.number().int().nonnegative(),
  Status: z.number().int(),
  Currency: z.string().min(3).max(8).optional(),
  Country: z.string().optional(),
  ReceivedDate: z.string().optional(),
  QrCodeString: z.string().optional(),
  QrCodeBase64Image: z.string().optional(),
  SentOrderId: z.string().optional(),
  AcquirerOrderId: z.string().optional(),
  EndToEndId: z.string().optional(),
  ProofOfSale: z.string().optional(),
  Tid: z.string().optional(),
  ReturnCode: z.union([z.string(), z.number()]).optional(),
  ReturnMessage: z.string().optional(),
  ProviderReturnCode: z.union([z.string(), z.number()]).optional(),
  ProviderReturnMessage: z.string().optional(),
  VoidedAmount: z.number().int().nonnegative().optional(),
});

export type CieloSalePaymentDto = z.infer<typeof cieloSalePaymentSchema>;

export const cieloSaleResponseSchema = z.object({
  MerchantOrderId: z.string().min(1),
  Payment: cieloSalePaymentSchema,
});

export type CieloSaleResponseDto = z.infer<typeof cieloSaleResponseSchema>;

export const cieloMerchantOrderQueryResponseSchema = z.object({
  Payments: z
    .array(
      z.object({
        PaymentId: z.uuid(),
        ReceveidDate: z.string().optional(),
        ReceivedDate: z.string().optional(),
      }),
    )
    .default([]),
});

export type CieloMerchantOrderQueryResponseDto = z.infer<
  typeof cieloMerchantOrderQueryResponseSchema
>;

export const cieloVoidResponseSchema = z.object({
  Status: z.number().int(),
  ReturnCode: z.union([z.string(), z.number()]).optional(),
  ReturnMessage: z.string().optional(),
  ReasonCode: z.union([z.string(), z.number()]).optional(),
  ReasonMessage: z.string().optional(),
  ProviderReturnCode: z.union([z.string(), z.number()]).optional(),
  ProviderReturnMessage: z.string().optional(),
  AuthorizationCode: z.string().optional(),
  Tid: z.string().optional(),
  ProofOfSale: z.string().optional(),
});

export type CieloVoidResponseDto = z.infer<typeof cieloVoidResponseSchema>;

export const cieloErrorItemSchema = z.object({
  Code: z.union([z.number(), z.string()]),
  Message: z.string().optional(),
});

export const cieloErrorArraySchema = z.array(cieloErrorItemSchema);

export type CieloErrorArrayDto = z.infer<typeof cieloErrorArraySchema>;

/**
 * Cielo "Post de Notificação" payload (unauthenticated hint).
 * Source: https://docs.cielo.com.br/ecommerce-cielo/docs/webhook
 */
export const cieloNotificationSchema = z.object({
  PaymentId: z.uuid(),
  ChangeType: z.number().int().min(1).max(6),
  RecurrentPaymentId: z.uuid().optional(),
});

export type CieloNotificationDto = z.infer<typeof cieloNotificationSchema>;
