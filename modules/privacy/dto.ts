import { z } from "zod";
import type { DbExecutor } from "@/lib/db/types";

export const CONSENT_PURPOSES = [
  "terms",
  "privacy",
  "marketing_email",
  "invoice_cpf",
] as const;

export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export const updateMarketingConsentSchema = z.object({
  granted: z.boolean(),
});

export const PRIVACY_VERIFY_TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/;
export const PRIVACY_VERIFY_TOKEN_TTL_HOURS = 24;
export const PRIVACY_VERIFY_TOKEN_TTL_MS =
  PRIVACY_VERIFY_TOKEN_TTL_HOURS * 60 * 60 * 1_000;

export const submitPrivacyRequestSchema = z.object({
  type: z.enum(["export", "erasure"]),
});

export const publicPrivacyRequestSchema = z
  .object({
    email: z.string().trim().email("Informe um e-mail válido.").max(254),
    type: z.enum(["export", "erasure"]),
  })
  .strict();

export const confirmPublicPrivacyRequestSchema = z
  .object({
    token: z.string().trim().min(1, "Link de confirmação inválido ou expirado."),
  })
  .strict();

export const adminPrivacyListFilterSchema = z.object({
  status: z
    .enum([
      "open",
      "pending_verification",
      "in_progress",
      "done",
      "rejected",
      "all",
    ])
    .default("open"),
});

export const adminPrivacyProcessSchema = z.object({
  requestId: z.uuid("Solicitação inválida."),
  verificationMethod: z
    .string()
    .trim()
    .min(5, "Descreva como a identidade foi verificada (mín. 5 caracteres).")
    .max(200, "A nota de verificação deve ter no máximo 200 caracteres."),
});

export const adminPrivacyRejectSchema = z.object({
  requestId: z.uuid("Solicitação inválida."),
  reason: z
    .string()
    .trim()
    .min(5, "Informe o motivo da recusa (mín. 5 caracteres).")
    .max(300, "O motivo deve ter no máximo 300 caracteres."),
});

export const deleteCustomerAccountSchema = z.object({
  currentPassword: z.string().min(1, "Informe sua senha atual.").max(128),
  confirmation: z
    .string()
    .trim()
    .refine(
      (v) => v === "EXCLUIR",
      'Digite "EXCLUIR" em maiúsculas para confirmar.',
    ),
});

export interface ConsentDto {
  id: string;
  purpose: ConsentPurpose;
  granted: boolean;
  documentVersion: string;
  createdAt: string;
}

export interface PrivacyRequestDto {
  id: string;
  type: "export" | "erasure";
  status: "pending_verification" | "open" | "in_progress" | "done" | "rejected";
  requestedAt: string;
  processedAt: string | null;
}

export interface AdminPrivacyRequestDto {
  id: string;
  customerId: string | null;
  contactEmail: string;
  type: "export" | "erasure";
  status: "pending_verification" | "open" | "in_progress" | "done" | "rejected";
  requestedAt: string;
  verifiedAt: string | null;
  processedBy: string | null;
  processedAt: string | null;
  notes: string | null;
}

export const privacyExportAccountSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    emailVerified: z.boolean(),
    createdAt: z.string(),
    anonymizedAt: z.string().nullable(),
  })
  .strict();

export const privacyExportAddressSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    cep: z.string(),
    street: z.string(),
    number: z.string(),
    complement: z.string().nullable(),
    neighborhood: z.string(),
    city: z.string(),
    reference: z.string().nullable(),
    isDefault: z.boolean(),
    createdAt: z.string(),
  })
  .strict();

export const privacyExportConsentSchema = z
  .object({
    id: z.string(),
    subjectType: z.enum(["customer", "guest"]),
    purpose: z.enum(CONSENT_PURPOSES),
    granted: z.boolean(),
    documentVersion: z.string(),
    createdAt: z.string(),
  })
  .strict();

export const privacyExportOrderItemSchema = z
  .object({
    id: z.string(),
    nameSnapshot: z.string(),
    eanSnapshot: z.string().nullable(),
    unitPriceCents: z.number().int().min(0),
    originalQuantity: z.number().int().min(1),
    quantity: z.number().int().min(0),
    lineTotalCents: z.number().int().min(0),
    unavailableReason: z.string().nullable(),
  })
  .strict();

export const privacyExportOrderSchema = z
  .object({
    id: z.string(),
    number: z.string(),
    status: z.string(),
    fulfillmentType: z.enum(["pickup", "delivery"]),
    paymentMode: z.enum(["online", "pay_at_store"]),
    contactName: z.string(),
    contactEmail: z.string(),
    contactPhone: z.string(),
    customerNote: z.string().nullable(),
    deliveryAddress: z.record(z.string(), z.unknown()).nullable(),
    subtotalCents: z.number().int().min(0),
    discountCents: z.number().int().min(0),
    shippingCents: z.number().int().min(0),
    totalCents: z.number().int().min(0),
    refundedCents: z.number().int().min(0),
    createdAt: z.string(),
    items: z.array(privacyExportOrderItemSchema),
  })
  .strict();

export const privacyExportPayloadSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    exportedAt: z.string(),
    requestId: z.uuid(),
    subjectType: z.enum(["customer", "guest"]),
    account: privacyExportAccountSchema.nullable(),
    addresses: z.array(privacyExportAddressSchema),
    consents: z.array(privacyExportConsentSchema),
    orders: z.array(privacyExportOrderSchema),
  })
  .strict();

export type PrivacyExportPayloadDto = z.infer<typeof privacyExportPayloadSchema>;

export interface PrivacyError {
  code:
    | "FORBIDDEN"
    | "INVALID_INPUT"
    | "INVALID_CREDENTIALS"
    | "INVALID_TOKEN"
    | "INVALID_STATE"
    | "NOT_FOUND"
    | "RATE_LIMITED"
    | "ERASURE_BLOCKED"
    | "INTERNAL_ERROR";
  message: string;
}

/**
 * Implemented by each domain module that holds customer personal data and wired in
 * `app/_composition/privacy.ts` to keep the module dependency graph acyclic (F1-08).
 */
export interface PrivacyEraser {
  readonly domain: string;
  eraseCustomerData(
    tx: DbExecutor,
    customerId: string,
    now: Date,
  ): Promise<void>;
}

export interface PrivacyExporter {
  readonly domain: string;
  exportCustomerData(
    db: DbExecutor,
    customerId: string,
  ): Promise<Record<string, unknown>>;
}

export type CanEraseCustomerHook = (
  db: DbExecutor,
  customerId: string,
) => Promise<{ allowed: boolean; reason?: string }>;
