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

export interface CieloCreateCreditCardRequestDto {
  readonly MerchantOrderId: string;
  readonly Customer: {
    readonly Name: string;
  };
  readonly Payment: {
    readonly Type: "CreditCard";
    readonly Amount: number;
    readonly Installments: number;
    readonly Interest: "ByMerchant";
    readonly Capture: true;
    readonly SoftDescriptor?: string;
    readonly CreditCard: {
      readonly PaymentToken: string;
    };
  };
}

export const cieloFraudAnalysisResponseSchema = z.object({
  Id: z.string().optional(),
  Status: z.number().int().optional(),
  StatusDescription: z.string().optional(),
  FraudAnalysisReasonCode: z.union([z.string(), z.number()]).optional(),
});

export const cieloSalePaymentSchema = z.object({
  PaymentId: z.uuid(),
  Type: z.string().min(1),
  Provider: z.string().optional(),
  Amount: z.number().int().nonnegative(),
  Installments: z.number().int().positive().optional(),
  Capture: z.boolean().optional(),
  SoftDescriptor: z.string().optional(),
  Status: z.number().int(),
  Currency: z.string().min(3).max(8).optional(),
  Country: z.string().optional(),
  ReceivedDate: z.string().optional(),
  CapturedDate: z.string().optional(),
  QrCodeString: z.string().optional(),
  QrCodeBase64Image: z.string().optional(),
  SentOrderId: z.string().optional(),
  AcquirerOrderId: z.string().optional(),
  EndToEndId: z.string().optional(),
  ProofOfSale: z.string().optional(),
  Tid: z.string().optional(),
  AuthorizationCode: z.string().optional(),
  AuthenticationUrl: z.string().optional(),
  ReturnCode: z.union([z.string(), z.number()]).optional(),
  ReturnMessage: z.string().optional(),
  ProviderReturnCode: z.union([z.string(), z.number()]).optional(),
  ProviderReturnMessage: z.string().optional(),
  VoidedAmount: z.number().int().nonnegative().optional(),
  FraudAnalysis: cieloFraudAnalysisResponseSchema.optional(),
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

/**
 * Cielo/Braspag OAuth2 token response used to request a Silent Order Post AccessToken.
 */
export const cieloSopOAuthResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
});

export type CieloSopOAuthResponseDto = z.infer<typeof cieloSopOAuthResponseSchema>;

/**
 * Cielo/Braspag Silent Order Post `POST /post/api/public/v2/accesstoken` response.
 */
export const cieloSopAccessTokenResponseSchema = z.object({
  MerchantId: z.string().min(1).optional(),
  AccessToken: z.string().min(1),
  ExpiresIn: z.union([z.string(), z.number()]).optional(),
  Issued: z.string().optional(),
});

export type CieloSopAccessTokenResponseDto = z.infer<
  typeof cieloSopAccessTokenResponseSchema
>;
