import { z } from "zod";
import type { DeliveryAddressSnapshot } from "@/modules/fulfillment/dto";
import { isErr } from "@/lib/result";
import { toWhatsAppNumber } from "./notifications";
import type { OrderStatus } from "./schema";

export const DELIVERY_NOTE_MAX_LENGTH = 100;

// Reject ASCII control characters (0x00–0x1F and 0x7F) including CR/LF/tabs
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * Validates an optional staff dispatch note (`markOutForDelivery`, F3d-04 Decision b):
 * trimmed, max 100 chars, no control characters. Empty string normalizes to `undefined`.
 */
export const optionalDeliveryNoteSchema = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => !CONTROL_CHAR_REGEX.test(value), {
    message: "Observação não pode conter caracteres de controle ou quebras de linha.",
  })
  .refine((value) => value.length <= DELIVERY_NOTE_MAX_LENGTH, {
    message: `Observação deve ter no máximo ${DELIVERY_NOTE_MAX_LENGTH} caracteres.`,
  })
  .transform((value) => (value.length === 0 ? undefined : value));

/**
 * Validates a required failed-delivery attempt note (`recordDeliveryAttemptFailed`, F3d-04 AC-3, Decision d):
 * trimmed, 1..100 chars, no control characters.
 */
export const requiredDeliveryAttemptNoteSchema = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => value.length >= 1, {
    message: "Informe o motivo ou observação da tentativa de entrega.",
  })
  .refine((value) => !CONTROL_CHAR_REGEX.test(value), {
    message: "Observação não pode conter caracteres de controle ou quebras de linha.",
  })
  .refine((value) => value.length <= DELIVERY_NOTE_MAX_LENGTH, {
    message: `Observação deve ter no máximo ${DELIVERY_NOTE_MAX_LENGTH} caracteres.`,
  });

/**
 * Conservative allowlist of delivery order statuses where staff can reschedule
 * the delivery slot (F3d-04 AC-2, Decision e):
 * refuses `OUT_FOR_DELIVERY`, `READY`, and all terminal/cancelled statuses.
 */
export const RESCHEDULABLE_DELIVERY_STATUSES: readonly OrderStatus[] = [
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "PAID",
  "PREPARING",
] as const;

export function isReschedulableDeliveryStatus(status: OrderStatus): boolean {
  return RESCHEDULABLE_DELIVERY_STATUSES.includes(status);
}

/**
 * Delivery order statuses listed in `/admin/entregas` (F3d-04 AC-1, AC-7, Decision f):
 * paid/preparing/ready (to dispatch) + out for delivery (to track, record attempts, or complete).
 */
export const DELIVERY_PANEL_QUEUE_STATUSES: readonly OrderStatus[] = [
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
] as const;

function readStr(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return "";
}

export interface FormattedFullDeliveryAddress {
  readonly line1: string;
  readonly line2: string;
  readonly neighborhood: string;
  readonly reference: string | null;
  readonly cepFormatted: string | null;
  readonly singleLine: string;
}

/**
 * Formats the full delivery address for authenticated unit staff ONLY (admin detail and
 * printable courier sheet — NEVER for public pages, e-mails, URLs, or logs).
 */
export function formatFullDeliveryAddress(
  address: DeliveryAddressSnapshot | Record<string, unknown> | null | undefined,
): FormattedFullDeliveryAddress | null {
  if (!address || typeof address !== "object") {
    return null;
  }

  const record = address as Record<string, unknown>;
  const street = readStr(record, "street", "logradouro");
  const number = readStr(record, "number", "numero");
  const complement = readStr(record, "complement", "complemento");
  const neighborhood = readStr(record, "neighborhood", "bairro");
  const city = readStr(record, "city", "cidade");
  const state = readStr(record, "state", "uf", "estado").toUpperCase();
  const rawCep = readStr(record, "cep").replace(/\D/g, "");
  const cepFormatted =
    rawCep.length === 8 ? `${rawCep.slice(0, 5)}-${rawCep.slice(5)}` : rawCep || null;
  const reference = readStr(record, "reference", "referencia") || null;

  const streetAndNumber = [street, number].filter(Boolean).join(", ");
  const line1 = complement
    ? `${streetAndNumber} (${complement})`
    : streetAndNumber;
  const cityState = city && state ? `${city}/${state}` : city || state;
  const line2Parts = [
    neighborhood,
    cityState,
    cepFormatted ? `CEP ${cepFormatted}` : "",
  ].filter(Boolean);
  const line2 = line2Parts.join(" — ");

  const singleLine = [streetAndNumber, neighborhood, cityState, cepFormatted]
    .filter(Boolean)
    .join(", ");

  if (!singleLine) {
    return null;
  }

  return {
    line1: line1 || singleLine,
    line2,
    neighborhood,
    reference,
    cepFormatted,
    singleLine,
  };
}

/**
 * Builds the manual staff-clicked Google Maps search link (F3d-04 AC-5, Decision g).
 * Never fetched or embedded; opened only on explicit human click (`target="_blank" rel="noopener noreferrer"`).
 */
export function buildGoogleMapsSearchUrl(
  address: DeliveryAddressSnapshot | Record<string, unknown> | null | undefined,
): string | null {
  const formatted = formatFullDeliveryAddress(address);
  if (!formatted) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(formatted.singleLine)}`;
}

/**
 * Builds a manual staff WhatsApp link for delivery contact (F3d-04 AC-5, Decision g).
 * Reuses `toWhatsAppNumber` and strictly excludes product names, prices, and internal notes.
 */
export function buildDeliveryWhatsAppLink(
  phone: string,
  orderNumber: string,
): string | null {
  const phoneRes = toWhatsAppNumber(phone);
  if (isErr(phoneRes)) return null;
  const cleanNumber = orderNumber.trim();
  const message = `Olá! Entramos em contato sobre a entrega do seu pedido ${cleanNumber} da Santa Luzia Farmácias.`;
  return `https://wa.me/${phoneRes.value}?text=${encodeURIComponent(message)}`;
}

/**
 * Formats a distance in meters into a compact PT-BR label (e.g. "850 m" or "2,4 km").
 */
export function formatDistancePt(distanceM: number | null | undefined): string | null {
  if (typeof distanceM !== "number" || !Number.isFinite(distanceM) || distanceM < 0) {
    return null;
  }
  if (distanceM < 1000) {
    return `${Math.round(distanceM)} m`;
  }
  const km = (distanceM / 1000).toFixed(1).replace(".", ",");
  return `${km} km`;
}
