import { z } from "zod";
import type { SettingKey, SettingScope } from "./registry";

export type { SettingKey, SettingScope };

export interface SettingRecordDto<T = unknown> {
  key: SettingKey;
  scope: SettingScope;
  scopeId: string;
  value: T;
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  isDefault: boolean;
}

export interface UnitProfileDto {
  unitId: string;
  slug: string;
  name: string;
  shortName: string;
  active: boolean;
  legalName: string | null;
  cnpj: string | null;
  addressLine: string;
  neighborhood: string;
  city: string;
  state: string;
  cep: string;
  lat: number | null;
  lng: number | null;
  phone: string;
  whatsapp: string;
  email: string | null;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  temporarilyClosed: boolean;
  notes: string | null;
  updatedAt: string | null;
}

export interface UnitHourIntervalDto {
  id: string;
  unitId: string;
  weekday: number;
  /** Canonical "HH:MM" */
  opens: string;
  /** Canonical "HH:MM" */
  closes: string;
}

export interface UnitClosureDto {
  id: string;
  unitId: string | null;
  /** "YYYY-MM-DD" */
  date: string;
  /** Canonical "HH:MM" or null if closed all day */
  opens: string | null;
  /** Canonical "HH:MM" or null if closed all day */
  closes: string | null;
  reason: string;
}

export interface SettingError {
  readonly code:
    | "UNKNOWN_KEY"
    | "INVALID_SCOPE"
    | "FORBIDDEN"
    | "UNAUTHENTICATED"
    | "VALIDATION_ERROR"
    | "VERSION_CONFLICT"
    | "NOT_FOUND";
  readonly message: string;
}

export const updateUnitProfileInputSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  legalName: z.string().trim().max(200).optional().nullable(),
  cnpj: z.string().trim().max(18).optional().nullable(),
  addressLine: z.string().trim().min(3, "Endereço obrigatório.").max(240),
  neighborhood: z.string().trim().min(2, "Bairro obrigatório.").max(120),
  city: z.string().trim().min(2, "Cidade obrigatória.").max(120),
  state: z.string().trim().length(2, "UF deve ter 2 letras.").toUpperCase(),
  cep: z.string().trim().min(8, "CEP inválido.").max(10),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  phone: z.string().trim().min(8, "Telefone obrigatório.").max(20),
  whatsapp: z.string().trim().min(8, "WhatsApp obrigatório.").max(20),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => (v.length === 0 ? null : v))
    .nullable()
    .optional()
    .refine(
      (v) => v === undefined || v === null || z.email().safeParse(v).success,
      "E-mail inválido.",
    ),
  pickupEnabled: z.boolean(),
  deliveryEnabled: z.boolean(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export type UpdateUnitProfileInput = z.infer<typeof updateUnitProfileInputSchema>;

const hhmmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use o formato HH:MM.");

export const replaceUnitHoursInputSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  intervals: z
    .array(
      z.object({
        weekday: z.number().int().min(0).max(6),
        opens: hhmmSchema,
        closes: hhmmSchema,
      }),
    )
    .max(42),
});

export type ReplaceUnitHoursInput = z.infer<typeof replaceUnitHoursInputSchema>;

export const createUnitClosureInputSchema = z
  .object({
    unitId: z.uuid("Unidade inválida.").nullable(),
    date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida (use AAAA-MM-DD)."),
    opens: hhmmSchema.nullable(),
    closes: hhmmSchema.nullable(),
    reason: z.string().trim().min(2, "Informe o motivo.").max(200),
  })
  .refine(
    (v) =>
      (v.opens === null && v.closes === null) ||
      (v.opens !== null && v.closes !== null && v.opens < v.closes),
    {
      message:
        "Para horário especial, informe abertura e fechamento válidos (abertura < fechamento).",
    },
  );

export type CreateUnitClosureInput = z.infer<typeof createUnitClosureInputSchema>;

export const deleteUnitClosureInputSchema = z.object({
  closureId: z.uuid("Exceção inválida."),
});

export const toggleUnitTemporarilyClosedInputSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  temporarilyClosed: z.boolean(),
  reason: z.string().trim().max(200).optional(),
});

export type ToggleUnitTemporarilyClosedInput = z.infer<
  typeof toggleUnitTemporarilyClosedInputSchema
>;

export interface PublicLegalUnitDto {
  id: string;
  slug: string;
  name: string;
  shortName: string;
  addressLine: string;
  neighborhood: string;
  city: string;
  state: string;
  cep: string;
  phone: string;
  whatsapp: string;
  email: string | null;
}

export interface PublicStoreLegalInfoDto {
  legalName: string | null;
  cnpj: string | null;
  afe: string | null;
  sanitaryLicense: string | null;
  rtName: string | null;
  rtCrf: string | null;
  dpoEmail: string | null;
  termsVersion: string;
  privacyVersion: string;
  returnsVersion: string;
  units: PublicLegalUnitDto[];
}

export interface ReadinessCheckItem {
  id: string;
  label: string;
  ok: boolean;
  severity: "blocker" | "warning" | "info";
  detail: string;
  fixHref: string;
  fixLabel: string;
}

export interface StoreReadinessReport {
  ready: boolean;
  blockers: ReadinessCheckItem[];
  warnings: ReadinessCheckItem[];
  featureFlags: ReadinessCheckItem[];
  missingLabels: string[];
}

export interface StoreReadinessProbes {
  hasSellableCategory: () => Promise<boolean>;
  hasPublishedProductWithImage: () => Promise<boolean>;
  isMailConfigured: () => boolean;
  hasActiveAdminWith2fa: () => Promise<boolean>;
  cspMode: () => string;
  hasRecentBackup?: () => Promise<boolean>;
}

export interface CheckoutReadinessProbes {
  hasUnitStockReview: (unitId: string) => Promise<boolean>;
}

export interface UnitCheckoutReadinessReport {
  unitId: string;
  ready: boolean;
  blockers: ReadinessCheckItem[];
  missingLabels: string[];
}
