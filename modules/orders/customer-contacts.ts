import { z } from "zod";
import type { FulfillmentType, OrderStatus, PaymentMode } from "./schema";

export const ANONYMIZED_CONTACT_NAME = "Cliente removido";
export const ANONYMIZED_CONTACT_EMAIL = "anonimizado@invalid";
export const MAX_ADMIN_CUSTOMERS_LIMIT = 50;

export const OPEN_ORDER_STATUSES_FOR_ERASURE: readonly OrderStatus[] = [
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "CONFIRMED_PAY_AT_STORE",
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
] as const;

/**
 * Normalizes a contact e-mail for deterministic deduplication and subject matching.
 */
export function normalizeContactEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Normalizes a Brazilian phone number to digits-only without the +55 country prefix
 * when a 12- or 13-digit BR number is supplied, so "(48) 99999-1234", "48999991234",
 * and "+55 48 99999-1234" collapse to the same key.
 */
export function normalizeContactPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    return digits.slice(2);
  }
  return digits;
}

export function isAnonymizedContactEmail(raw: string): boolean {
  const normalized = normalizeContactEmail(raw);
  return (
    normalized === ANONYMIZED_CONTACT_EMAIL ||
    (normalized.startsWith("deleted+") && normalized.endsWith("@invalid")) ||
    normalized.startsWith("hmac:")
  );
}

/**
 * Builds a deterministic deduplication key for a contact derived from orders.
 * Prefers normalized e-mail when present and non-anonymized; falls back to normalized phone.
 */
export function buildContactDedupeKey(email: string, phone: string): string | null {
  const normEmail = normalizeContactEmail(email);
  if (normEmail && !isAnonymizedContactEmail(normEmail)) {
    return `email:${normEmail}`;
  }
  const normPhone = normalizeContactPhone(phone);
  if (normPhone) {
    return `phone:${normPhone}`;
  }
  return null;
}

export const adminCustomerSearchSchema = z.object({
  query: z.string().trim().max(120).optional(),
  unitId: z.uuid().optional(),
});

export type AdminCustomerSearchInput = z.infer<typeof adminCustomerSearchSchema>;

export interface AdminCustomerSummaryDto {
  /** Opaque anchor order UUID used in `/admin/clientes/[id]` (zero PII in URL). */
  id: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  customerId: string | null;
  orderCount: number;
  lastOrderAt: string;
  unitShortNames: string[];
}

export interface AdminCustomerListDto {
  items: AdminCustomerSummaryDto[];
  totalMatched: number;
  limit: number;
  truncated: boolean;
}

export interface AdminCustomerOrderSummaryDto {
  id: string;
  number: string;
  status: OrderStatus;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  totalCents: number;
  unitId: string;
  unitShortName: string;
  createdAt: string;
}

export interface AdminCustomerDetailDto {
  id: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  customerId: string | null;
  orders: AdminCustomerOrderSummaryDto[];
}

export interface OrderPrivacyExportItemDto {
  id: string;
  nameSnapshot: string;
  eanSnapshot: string | null;
  unitPriceCents: number;
  originalQuantity: number;
  quantity: number;
  lineTotalCents: number;
  unavailableReason: string | null;
}

export interface OrderPrivacyExportDto {
  id: string;
  number: string;
  status: OrderStatus;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  customerNote: string | null;
  deliveryAddress: Record<string, unknown> | null;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  refundedCents: number;
  createdAt: string;
  items: OrderPrivacyExportItemDto[];
}
