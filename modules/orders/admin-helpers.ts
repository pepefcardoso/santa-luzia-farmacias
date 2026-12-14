import { z } from "zod";
import type {
  FiscalStatus,
  FulfillmentType,
  OrderStatus,
  PaymentMode,
} from "./schema";

export const ADMIN_ORDER_TABS = [
  "pending",
  "awaiting_payment",
  "preparing",
  "ready",
  "completed",
  "cancelled",
] as const;

export type AdminOrderTab = (typeof ADMIN_ORDER_TABS)[number];

export const ADMIN_TAB_STATUSES: Readonly<
  Record<AdminOrderTab, readonly OrderStatus[]>
> = {
  pending: ["PENDING_CONFIRMATION"],
  awaiting_payment: ["AWAITING_PAYMENT"],
  preparing: ["CONFIRMED_PAY_AT_STORE", "PAID", "PREPARING"],
  ready: ["READY", "OUT_FOR_DELIVERY"],
  completed: ["COMPLETED"],
  cancelled: ["REJECTED", "EXPIRED", "CANCELLED", "REFUNDED"],
};

export const ADMIN_TAB_LABELS_PT: Readonly<Record<AdminOrderTab, string>> = {
  pending: "Novos",
  awaiting_payment: "Aguardando pagamento",
  preparing: "Em separação",
  ready: "Prontos/Saiu",
  completed: "Finalizados",
  cancelled: "Cancelados/Expirados",
};

export function getAdminTabForStatus(status: OrderStatus): AdminOrderTab {
  for (const tab of ADMIN_ORDER_TABS) {
    if (ADMIN_TAB_STATUSES[tab].includes(status)) {
      return tab;
    }
  }
  return "cancelled";
}

export type OrderSlaLevel = "ok" | "warning" | "breached" | "none";

export interface OrderSlaStatusDto {
  businessMinutes: number;
  slaMinutes: number;
  level: OrderSlaLevel;
  label: string;
}

/**
 * Formats business minutes since creation into a compact Portuguese label.
 */
export function formatBusinessMinutesPt(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  if (safe < 60) {
    return `${safe} min úteis`;
  }
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m === 0 ? `${h}h úteis` : `${h}h ${m}min úteis`;
}

/**
 * Computes SLA badge status for an order using business minutes (F3a-04 AC-5).
 * SLA urgency applies to `PENDING_CONFIRMATION`; other statuses still report elapsed business minutes cleanly.
 */
export function computeOrderSlaStatus(
  businessMinutes: number,
  slaMinutes: number,
  status: OrderStatus,
  alertMinutes?: number,
): OrderSlaStatusDto {
  const safeMinutes = Math.max(0, Math.floor(businessMinutes));
  const safeSla = Math.max(1, Math.floor(slaMinutes));
  const safeAlert =
    alertMinutes !== undefined
      ? Math.max(1, Math.floor(alertMinutes))
      : Math.floor(safeSla * 0.7);
  const label = formatBusinessMinutesPt(safeMinutes);

  if (status !== "PENDING_CONFIRMATION") {
    return {
      businessMinutes: safeMinutes,
      slaMinutes: safeSla,
      level: "none",
      label,
    };
  }

  if (safeMinutes >= safeSla) {
    return {
      businessMinutes: safeMinutes,
      slaMinutes: safeSla,
      level: "breached",
      label: `SLA estourado (${label})`,
    };
  }

  if (safeMinutes >= safeAlert) {
    return {
      businessMinutes: safeMinutes,
      slaMinutes: safeSla,
      level: "warning",
      label: `Atenção (${label})`,
    };
  }

  return {
    businessMinutes: safeMinutes,
    slaMinutes: safeSla,
    level: "ok",
    label,
  };
}

/**
 * Extracts only the first name for list cards so full customer names are not exposed in queues (AC-10).
 */
export function extractCustomerFirstName(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return "Cliente";
  return trimmed.split(/\s+/)[0] ?? "Cliente";
}

export const ORDER_SOUND_STORAGE_KEY = "sl_admin_orders_sound_v1";

export const orderSoundPreferenceSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

export function parseOrderSoundPreference(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = orderSoundPreferenceSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.enabled : false;
  } catch {
    return false;
  }
}

export function serializeOrderSoundPreference(enabled: boolean): string {
  return JSON.stringify({ enabled });
}

export const FISCAL_STATUS_LABELS_PT: Readonly<Record<FiscalStatus, string>> = {
  not_entered: "Fiscal pendente",
  entered: "Lançado no Trier",
  invoiced: "NF emitida",
};

export const FULFILLMENT_TYPE_LABELS_PT: Readonly<
  Record<FulfillmentType, string>
> = {
  pickup: "Retirada",
  delivery: "Entrega",
};

export const PAYMENT_MODE_LABELS_PT: Readonly<Record<PaymentMode, string>> = {
  pay_at_store: "Pagar na loja",
  online: "Pagamento online",
};

export const STORE_PAYMENT_METHOD_LABELS_PT: Readonly<Record<string, string>> =
  {
    cash: "Dinheiro",
    pix: "Pix",
    debit_card: "Cartão de débito",
    credit_card: "Cartão de crédito",
  };
