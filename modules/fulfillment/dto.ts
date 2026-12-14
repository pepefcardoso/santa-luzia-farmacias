import { z } from "zod";
import type { Cents } from "@/lib/money";

const hhmmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use o formato HH:MM (ex.: 08:30).");

export const deliveryFeeBandItemSchema = z.object({
  maxDistanceM: z
    .number()
    .int("A distância máxima da faixa deve ser um número inteiro em metros.")
    .positive("A distância máxima da faixa deve ser maior que zero.")
    .max(100_000, "A distância máxima da faixa não pode exceder 100.000 m."),
  feeCents: z
    .number()
    .int("O valor do frete deve ser inteiro em centavos.")
    .min(0, "O valor do frete não pode ser negativo.")
    .max(1_000_000, "O valor do frete excede o limite permitido."),
  sort: z.number().int().min(0).optional(),
});

export type DeliveryFeeBandItemInput = z.infer<typeof deliveryFeeBandItemSchema>;

export const replaceDeliveryFeeBandsInputSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  bands: z
    .array(deliveryFeeBandItemSchema)
    .max(50, "Cadastre no máximo 50 faixas de frete por unidade."),
  maxDistanceM: z.number().int().min(0).max(100_000).optional(),
});

export type ReplaceDeliveryFeeBandsInput = z.infer<
  typeof replaceDeliveryFeeBandsInputSchema
>;

export const deliverySlotRuleItemSchema = z.object({
  weekday: z
    .number()
    .int("Dia da semana inválido.")
    .min(0, "Dia da semana deve estar entre 0 (domingo) e 6 (sábado).")
    .max(6, "Dia da semana deve estar entre 0 (domingo) e 6 (sábado)."),
  starts: hhmmSchema,
  ends: hhmmSchema,
  slotMinutes: z
    .number()
    .int("A duração do slot deve ser um número inteiro em minutos.")
    .min(1, "A duração do slot deve ser de pelo menos 1 minuto.")
    .max(720, "A duração do slot não pode exceder 720 minutos."),
  capacity: z
    .number()
    .int("A capacidade deve ser um número inteiro.")
    .min(1, "A capacidade deve ser pelo menos 1.")
    .max(500, "A capacidade não pode exceder 500 entregas por slot."),
});

export type DeliverySlotRuleItemInput = z.infer<
  typeof deliverySlotRuleItemSchema
>;

export const replaceDeliverySlotRulesInputSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  rules: z
    .array(deliverySlotRuleItemSchema)
    .max(100, "Cadastre no máximo 100 regras de janela por unidade."),
});

export type ReplaceDeliverySlotRulesInput = z.infer<
  typeof replaceDeliverySlotRulesInputSchema
>;

export interface DeliveryFeeBandDto {
  readonly id: string;
  readonly unitId: string;
  readonly maxDistanceM: number;
  readonly feeCents: number;
  readonly sort: number;
}

export interface DeliverySlotRuleDto {
  readonly id: string;
  readonly unitId: string;
  readonly weekday: number;
  readonly starts: string;
  readonly ends: string;
  readonly slotMinutes: number;
  readonly capacity: number;
}

export interface ReplaceDeliverySlotRulesOutputDto {
  readonly rules: DeliverySlotRuleDto[];
  readonly warnings: string[];
}

export interface UnitDeliveryConfigDto {
  readonly bands: DeliveryFeeBandDto[];
  readonly rules: DeliverySlotRuleDto[];
}

export type FulfillmentErrorCode =
  | "FORBIDDEN"
  | "UNAUTHENTICATED"
  | "VALIDATION_ERROR"
  | "NOT_FOUND";

export interface FulfillmentError {
  readonly code: FulfillmentErrorCode;
  readonly message: string;
  readonly fieldErrors?: Record<string, string[]>;
}

export interface DeliveryFeeBandInput {
  readonly maxDistanceM: number;
  readonly feeCents: number;
  readonly sort?: number;
}

export interface DeliveryFeePricingSettings {
  readonly maxDistanceM: number;
  readonly minFeeCents: number;
  readonly freeAboveCents: number | null;
}

export type DeliveryFeeIneligibleReason =
  | "INVALID_DISTANCE"
  | "OUT_OF_RANGE"
  | "NO_BAND_COVERING_DISTANCE";

export type FeeForDistanceResult =
  | {
      readonly eligible: true;
      readonly feeCents: Cents;
      readonly freeDelivery: boolean;
      readonly matchedBandMaxDistanceM: number;
    }
  | {
      readonly eligible: false;
      readonly reason: DeliveryFeeIneligibleReason;
    };

export type DeliverySlotBookingStatus = "tentative" | "confirmed" | "released";

export interface DeliverySlotBookingInput {
  /** Local date in America/Sao_Paulo as "YYYY-MM-DD" */
  readonly slotDate: string;
  /** "HH:MM" or "HH:MM:SS" */
  readonly starts: string;
  /** "HH:MM" or "HH:MM:SS" */
  readonly ends: string;
  readonly status: DeliverySlotBookingStatus;
}

export interface DeliverySlotRuleInput {
  readonly weekday: number;
  readonly starts: string;
  readonly ends: string;
  readonly slotMinutes: number;
  readonly capacity: number;
}

export interface GeneratedDeliverySlot {
  readonly date: string;
  readonly starts: string;
  readonly ends: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly capacity: number;
  readonly bookedCount: number;
  readonly remainingCapacity: number;
}

/**
 * Delivery quote input schema (F3d-02 AC-4):
 * Intentionally strips any unknown/PII fields (such as customer name, email, phone)
 * so only minimal address data can ever reach outbound CEP/geocode/route providers.
 */
export const quoteDeliveryInputSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  cep: z
    .string()
    .trim()
    .min(1, "Informe o CEP.")
    .max(20, "CEP inválido."),
  street: z.string().trim().max(200).optional(),
  number: z
    .string()
    .trim()
    .min(1, "Informe o número do endereço.")
    .max(30, "Número muito longo."),
  subtotalCents: z
    .number()
    .int("Subtotal deve ser inteiro em centavos.")
    .min(0, "Subtotal não pode ser negativo.")
    .max(100_000_000, "Subtotal excede o limite permitido.")
    .optional()
    .default(0),
});

export type QuoteDeliveryInput = z.input<typeof quoteDeliveryInputSchema>;
export type ParsedQuoteDeliveryInput = z.infer<typeof quoteDeliveryInputSchema>;

export interface ResolvedDeliveryAddressDto {
  readonly cep: string;
  readonly street: string;
  readonly neighborhood: string;
  readonly city: string;
  readonly state: string;
  readonly ibgeCode: string | null;
}

export type DeliveryQuoteIneligibleReason =
  | "INVALID_CEP"
  | "CEP_NOT_FOUND"
  | "DELIVERY_DISABLED"
  | "UNIT_COORDINATES_MISSING"
  | "OUTSIDE_ALLOWED_CITY"
  | "OUT_OF_RANGE"
  | "NO_BAND_COVERING_DISTANCE"
  | "INVALID_DISTANCE"
  | "UNSUPPORTED_PROVIDER"
  | "CEP_PROVIDER_UNAVAILABLE"
  | "SERVICE_UNAVAILABLE";

export type DeliveryQuoteResultDto =
  | {
      readonly eligible: true;
      readonly distanceM: number;
      readonly durationS: number | null;
      readonly feeCents: Cents;
      readonly freeDelivery: boolean;
      readonly approx: boolean;
      readonly resolvedAddress: ResolvedDeliveryAddressDto;
    }
  | {
      readonly eligible: false;
      readonly reason: DeliveryQuoteIneligibleReason;
      readonly message: string;
      readonly whatsapp?: string | null;
      readonly distanceM?: number;
      readonly approx?: boolean;
    };

export const availableDeliverySlotsInputSchema = z
  .object({
    unitId: z.uuid("Unidade inválida."),
  })
  .strict();

export type AvailableDeliverySlotsInput = z.infer<
  typeof availableDeliverySlotsInputSchema
>;

export interface AvailableDeliverySlotsDto {
  readonly deliveryEnabled: boolean;
  readonly slots: GeneratedDeliverySlot[];
}

export interface ReserveDeliverySlotInput {
  readonly orderId: string;
  readonly unitId: string;
  /** Local date in America/Sao_Paulo as "YYYY-MM-DD" */
  readonly slotDate: string;
  /** "HH:MM" */
  readonly starts: string;
  /** "HH:MM" */
  readonly ends: string;
}

export interface ReserveDeliverySlotResultDto {
  readonly bookingId: string;
  readonly slotDate: string;
  readonly starts: string;
  readonly ends: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export type DeliverySlotBookingErrorCode =
  | "DELIVERY_DISABLED"
  | "SLOT_IN_PAST"
  | "SLOT_WITHIN_LEAD_TIME"
  | "SLOT_UNAVAILABLE"
  | "SLOT_FULL"
  | "SAME_SLOT";

export interface DeliverySlotBookingError {
  readonly code: DeliverySlotBookingErrorCode;
  readonly message: string;
}

export interface RescheduleDeliverySlotInput {
  readonly orderId: string;
  readonly unitId: string;
  /** Local date in America/Sao_Paulo as "YYYY-MM-DD" */
  readonly slotDate: string;
  /** "HH:MM" */
  readonly starts: string;
  /** "HH:MM" */
  readonly ends: string;
  readonly now: Date;
  readonly horizonDays?: number;
}

export interface RescheduleDeliverySlotResultDto {
  readonly bookingId: string;
  readonly previousSlot: {
    readonly slotDate: string;
    readonly starts: string;
    readonly ends: string;
  };
  readonly newSlot: {
    readonly slotDate: string;
    readonly starts: string;
    readonly ends: string;
    readonly startsAt: Date;
    readonly endsAt: Date;
  };
}

export const DELIVERY_SCHEDULE_VIEWS = ["day", "week"] as const;
export type DeliveryScheduleViewMode = (typeof DELIVERY_SCHEDULE_VIEWS)[number];

export const deliverySlotScheduleInputSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  view: z.enum(DELIVERY_SCHEDULE_VIEWS).default("day"),
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida (use AAAA-MM-DD).")
    .optional(),
});

export type DeliverySlotScheduleInput = z.input<
  typeof deliverySlotScheduleInputSchema
>;

export interface DeliveryScheduleSlotDto {
  readonly date: string;
  readonly starts: string;
  readonly ends: string;
  readonly capacity: number;
  readonly bookedCount: number;
  readonly remainingCapacity: number;
  readonly isFull: boolean;
  /** True when active bookings exist for a slot not present in current rules. */
  readonly fromLegacyRule: boolean;
}

export interface DeliveryScheduleDayDto {
  readonly date: string;
  readonly weekday: number;
  readonly weekdayLabel: string;
  readonly slots: DeliveryScheduleSlotDto[];
  readonly totalBooked: number;
  readonly totalCapacity: number;
}

export interface DeliverySlotScheduleDto {
  readonly unitId: string;
  readonly view: DeliveryScheduleViewMode;
  readonly anchorDate: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly days: DeliveryScheduleDayDto[];
}

export {
  deliveryAddressSnapshotSchema,
  formatDeliverySlotLabel,
  isDeliveryOptionAvailable,
  maskDeliveryAddress,
  type DeliveryAddressSnapshot,
} from "./address";
