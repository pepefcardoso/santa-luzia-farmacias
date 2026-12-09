import { z } from "zod";
import { APP_TIMEZONE } from "@/lib/time";

/**
 * Versioned immutable delivery address snapshot persisted on `order.delivery_address` (F3d-03 AC-6).
 */
export const deliveryAddressSnapshotSchema = z
  .object({
    v: z.literal(1),
    cep: z.string().regex(/^\d{8}$/, "CEP deve conter 8 dígitos."),
    street: z.string().trim().min(1, "Logradouro é obrigatório.").max(200),
    number: z.string().trim().min(1, "Número é obrigatório.").max(30),
    complement: z.string().trim().max(100).nullable(),
    neighborhood: z.string().trim().max(120),
    city: z.string().trim().min(1, "Cidade é obrigatória.").max(120),
    state: z
      .string()
      .trim()
      .regex(/^[A-Z]{2}$/, "UF deve conter 2 letras maiúsculas."),
    ibgeCode: z
      .string()
      .trim()
      .regex(/^\d{7}$/, "Código IBGE inválido.")
      .nullable(),
    reference: z.string().trim().max(200).nullable(),
  })
  .strict();

export type DeliveryAddressSnapshot = z.infer<
  typeof deliveryAddressSnapshotSchema
>;

function readStringField(
  obj: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return "";
}

/**
 * Masks a delivery address for public order tracking pages and transactional e-mails (F3d-03).
 *
 * Rule (Decision h):
 * - Shows ONLY street (`street`), neighborhood (`neighborhood`), and city/state (`city`/`state`).
 * - NEVER exposes house number (`number`), complement (`complement`), CEP (`cep`), or reference (`reference`).
 * - Full address is visible only to authorized unit staff (F3d-04).
 */
export function maskDeliveryAddress(
  address: DeliveryAddressSnapshot | Record<string, unknown> | null | undefined,
): string | null {
  if (!address || typeof address !== "object") {
    return null;
  }

  const record = address as Record<string, unknown>;
  const street = readStringField(record, "street", "logradouro");
  const neighborhood = readStringField(record, "neighborhood", "bairro");
  const city = readStringField(record, "city", "cidade");
  const state = readStringField(record, "state", "uf", "estado").toUpperCase();

  const cityState =
    city && state ? `${city}/${state}` : city || state || "";

  if (street && neighborhood && cityState) {
    return `${street} — ${neighborhood}, ${cityState}`;
  }
  if (street && cityState) {
    return `${street}, ${cityState}`;
  }
  if (street && neighborhood) {
    return `${street} — ${neighborhood}`;
  }
  if (neighborhood && cityState) {
    return `${neighborhood}, ${cityState}`;
  }
  if (street) {
    return street;
  }
  if (cityState) {
    return cityState;
  }
  return null;
}

/**
 * Formats a delivery slot window in `America/Sao_Paulo` for customer-facing display
 * (e.g. "10/12/2026, 14:00–16:00").
 */
export function formatDeliverySlotLabel(
  startsAt: Date | string,
  endsAt: Date | string,
): string {
  const startDate = startsAt instanceof Date ? startsAt : new Date(startsAt);
  const endDate = endsAt instanceof Date ? endsAt : new Date(endsAt);

  const datePart = new Intl.DateTimeFormat("pt-BR", {
    timeZone: APP_TIMEZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(startDate);

  const timeFmt = new Intl.DateTimeFormat("pt-BR", {
    timeZone: APP_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  return `${datePart}, ${timeFmt.format(startDate)}–${timeFmt.format(endDate)}`;
}

/**
 * Pure checkout eligibility rule for displaying/allowing the "Entrega" option (F3d-03 AC-4, AC-5).
 * Delivery requires `delivery.enabled` on the unit, valid unit coordinates, AND at least one
 * enabled online payment method (`payments.*.enabled`).
 */
export function isDeliveryOptionAvailable(params: {
  deliveryEnabled: boolean;
  hasUnitCoordinates: boolean;
  onlinePaymentAvailable: boolean;
}): boolean {
  return (
    params.deliveryEnabled &&
    params.hasUnitCoordinates &&
    params.onlinePaymentAvailable
  );
}
