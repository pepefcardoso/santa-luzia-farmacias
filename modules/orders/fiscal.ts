import { cents, formatBrl } from "@/lib/money";
import { formatDateTimeBr } from "@/lib/time";
import {
  FULFILLMENT_TYPE_LABELS_PT,
  PAYMENT_MODE_LABELS_PT,
  STORE_PAYMENT_METHOD_LABELS_PT,
} from "./admin-helpers";
import type {
  FiscalStatus,
  FulfillmentType,
  OrderStatus,
  PaymentMode,
} from "./schema";

export const MASKED_CPF = "***.***.***-**";

/**
 * Statuses representing confirmed orders eligible for the "pendente de lançamento" fiscal filter (F3a-05).
 */
export const FISCAL_PENDING_ELIGIBLE_STATUSES: readonly OrderStatus[] = [
  "AWAITING_PAYMENT",
  "CONFIRMED_PAY_AT_STORE",
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
  "COMPLETED",
];

/**
 * Strips all non-digit characters from a CPF string.
 */
export function normalizeCpf(raw: string): string {
  return raw.replace(/\D/g, "");
}

/**
 * Validates a Brazilian CPF using the official Modulo 11 two-check-digit algorithm.
 * Rejects repeated-digit sequences (e.g. `00000000000`, `11111111111`).
 */
export function isValidCpf(raw: string): boolean {
  const digits = normalizeCpf(raw);
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;

  let sum1 = 0;
  for (let i = 0; i < 9; i++) {
    sum1 += Number(digits[i]) * (10 - i);
  }
  const rem1 = (sum1 * 10) % 11;
  const check1 = rem1 === 10 ? 0 : rem1;
  if (check1 !== Number(digits[9])) return false;

  let sum2 = 0;
  for (let i = 0; i < 10; i++) {
    sum2 += Number(digits[i]) * (11 - i);
  }
  const rem2 = (sum2 * 10) % 11;
  const check2 = rem2 === 10 ? 0 : rem2;
  return check2 === Number(digits[10]);
}

/**
 * Formats an 11-digit CPF string as `000.000.000-00`.
 */
export function formatCpf(raw: string): string {
  const d = normalizeCpf(raw);
  if (d.length !== 11) return raw;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9, 11)}`;
}

/**
 * Strips whitespace and non-digit characters from an NF-e / NFC-e access key.
 */
export function normalizeNfeAccessKey(raw: string): string {
  return raw.replace(/\D/g, "");
}

/**
 * Computes the official SEFAZ Modulo 11 check digit for the first 43 digits of an NF-e/NFC-e access key.
 */
export function computeNfeCheckDigit(first43Digits: string): number {
  if (!/^\d{43}$/.test(first43Digits)) {
    throw new Error("Expected exactly 43 numeric digits.");
  }
  let sum = 0;
  let weight = 2;
  for (let i = 42; i >= 0; i--) {
    sum += Number(first43Digits[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const remainder = sum % 11;
  return remainder === 0 || remainder === 1 ? 0 : 11 - remainder;
}

/**
 * Validates a 44-digit NF-e / NFC-e access key including its Modulo 11 check digit (F3a-05 AC-4).
 */
export function isValidNfeAccessKey(raw: string): boolean {
  const digits = normalizeNfeAccessKey(raw);
  if (!/^\d{44}$/.test(digits)) return false;
  const expected = computeNfeCheckDigit(digits.slice(0, 43));
  return Number(digits[43]) === expected;
}

/**
 * Formats a 44-digit NF-e key in groups of 4 digits for readability.
 */
export function formatNfeAccessKey(raw: string): string {
  const digits = normalizeNfeAccessKey(raw);
  if (digits.length !== 44) return raw;
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
}

const ALLOWED_FISCAL_TRANSITIONS: Readonly<
  Record<FiscalStatus, readonly FiscalStatus[]>
> = {
  not_entered: ["entered"],
  entered: ["invoiced", "not_entered"],
  invoiced: ["entered"],
};

export function canTransitionFiscalStatus(
  from: FiscalStatus,
  to: FiscalStatus,
): boolean {
  return ALLOWED_FISCAL_TRANSITIONS[from].includes(to);
}

export function getPreviousFiscalStatus(
  current: FiscalStatus,
): FiscalStatus | null {
  if (current === "invoiced") return "entered";
  if (current === "entered") return "not_entered";
  return null;
}

export interface TrierLaunchItemInput {
  trierCodeSnapshot: string | null;
  eanSnapshot: string | null;
  nameSnapshot: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
}

export interface TrierLaunchOrderInput {
  number: string;
  createdAt: string;
  unitName: string;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  storePaymentMethod: string | null;
  storePaymentAmountCents: number | null;
  contactName: string;
  contactPhone: string;
  deliveryAddress: Record<string, unknown> | null;
  hasInvoiceCpf: boolean;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  items: readonly TrierLaunchItemInput[];
}

export function formatDeliveryAddressLine(
  address: Record<string, unknown> | null,
): string | null {
  if (!address) return null;
  const str = (key: string): string => {
    const val = address[key];
    return typeof val === "string" ? val.trim() : "";
  };
  const street = str("street") || str("logradouro") || str("addressLine");
  const number = str("number") || str("numero");
  const complement = str("complement") || str("complemento");
  const neighborhood = str("neighborhood") || str("bairro");
  const city = str("city") || str("cidade");
  const state = str("state") || str("estado");
  const zip = str("zip") || str("cep");
  const reference = str("reference") || str("referencia");

  const parts: string[] = [];
  if (street) {
    parts.push(number ? `${street}, ${number}` : street);
  }
  if (complement) parts.push(complement);
  if (neighborhood) parts.push(neighborhood);
  if (city) parts.push(state ? `${city}/${state}` : city);
  if (zip) parts.push(`CEP ${zip}`);
  if (reference) parts.push(`Ref.: ${reference}`);

  return parts.length > 0 ? parts.join(" — ") : null;
}

/**
 * Formats an order into plain text for the "Copiar tudo" action in the "Lançar no Trier" panel (F3a-05 AC-6).
 * Strictly uses CURRENT post-revision items (`quantity > 0`) and NEVER includes raw CPF.
 * Provisional format documented in `docs/design/trier-launch-fields.md`.
 */
export function formatTrierLaunchText(order: TrierLaunchOrderInput): string {
  const activeItems = order.items.filter((item) => item.quantity > 0);
  const paymentSummary = order.storePaymentMethod
    ? `${PAYMENT_MODE_LABELS_PT[order.paymentMode]} — ${
        STORE_PAYMENT_METHOD_LABELS_PT[order.storePaymentMethod] ??
        order.storePaymentMethod
      } (${formatBrl(cents(order.storePaymentAmountCents ?? order.totalCents))})`
    : `${PAYMENT_MODE_LABELS_PT[order.paymentMode]} (${formatBrl(cents(order.totalCents))})`;

  const lines: string[] = [
    `PEDIDO: ${order.number}`,
    `UNIDADE: ${order.unitName}`,
    `DATA: ${formatDateTimeBr(new Date(order.createdAt))}`,
    `MODALIDADE: ${FULFILLMENT_TYPE_LABELS_PT[order.fulfillmentType]}`,
    `CLIENTE: ${order.contactName}`,
    `TELEFONE: ${order.contactPhone}`,
  ];

  const addressLine = formatDeliveryAddressLine(order.deliveryAddress);
  if (order.fulfillmentType === "delivery" && addressLine) {
    lines.push(`ENDERECO: ${addressLine}`);
  }

  lines.push(
    `CPF NA NOTA: ${order.hasInvoiceCpf ? "Solicitado (revelar no painel)" : "Não solicitado"}`,
  );
  lines.push(`PAGAMENTO: ${paymentSummary}`);
  lines.push("");
  lines.push("ITENS (ATUAIS):");

  activeItems.forEach((item, index) => {
    const trierCode = item.trierCodeSnapshot ?? "—";
    const ean = item.eanSnapshot ?? "—";
    const unitPrice = formatBrl(cents(item.unitPriceCents));
    const lineTotal = formatBrl(cents(item.lineTotalCents));
    lines.push(
      `${index + 1}. [TRIER: ${trierCode} | EAN: ${ean}] ${item.nameSnapshot} | Qtd: ${item.quantity} | Unit: ${unitPrice} | Desc: ${formatBrl(cents(0))} | Subtotal: ${lineTotal}`,
    );
  });

  lines.push("");
  lines.push("TOTAIS:");
  lines.push(`Subtotal: ${formatBrl(cents(order.subtotalCents))}`);
  lines.push(`Desconto: ${formatBrl(cents(order.discountCents))}`);
  lines.push(`Frete: ${formatBrl(cents(order.shippingCents))}`);
  lines.push(`TOTAL: ${formatBrl(cents(order.totalCents))}`);

  return lines.join("\n");
}
