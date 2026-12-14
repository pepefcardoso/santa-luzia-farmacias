import { err, ok, type Result } from "@/lib/result";
import type { OrderReasonCode, OrderStatus } from "./dto";

export const ORDER_EMAIL_TEMPLATES = [
  "order.received",
  "order.staff_new",
  "order.confirmed_pay_at_store",
  "order.payment_link",
  "order.paid",
  "order.adjusted",
  "order.rejected",
  "order.ready",
  "order.out_for_delivery",
  "order.rescheduled",
  "order.expired",
  "order.reservation_expired",
  "order.cancelled",
  "order.sla_warning",
  "order.sla_breach",
  "order.pickup_hold_paid_alert",
] as const;

export type OrderEmailTemplate = (typeof ORDER_EMAIL_TEMPLATES)[number];

export const ORDER_REASON_LABELS_PT: Readonly<Record<OrderReasonCode, string>> =
  {
    out_of_stock: "Indisponibilidade de estoque na unidade",
    damaged: "Produto avariado na conferência",
    customer_request: "Solicitação do cliente",
    no_show: "Pedido não retirado dentro do prazo de guarda",
    other: "Motivo operacional da unidade",
  };

export const ORDER_STATUS_LABELS_PT: Readonly<Record<OrderStatus, string>> = {
  PENDING_CONFIRMATION: "Aguardando confirmação da loja",
  AWAITING_PAYMENT: "Aguardando pagamento",
  CONFIRMED_PAY_AT_STORE: "Confirmado (pagamento na retirada)",
  PAID: "Pagamento confirmado",
  PREPARING: "Em separação",
  READY: "Pronto para retirada",
  OUT_FOR_DELIVERY: "Saiu para entrega",
  COMPLETED: "Concluído",
  REJECTED: "Recusado pela loja",
  EXPIRED: "Expirado",
  CANCELLED: "Cancelado",
  REFUNDED: "Reembolsado",
};

export type OrderTransitionKey =
  | "INITIAL->PENDING_CONFIRMATION"
  | `${OrderStatus}->${OrderStatus}`;

/**
 * Exhaustive mapping of every transition in `ORDER_TRANSITIONS` (plus creation)
 * to the transactional e-mail templates to enqueue (F3a-02 AC-13).
 * Transitions with no e-mail explicitly map to `[]`.
 */
export const ORDER_TRANSITION_EMAIL_MAP: Readonly<
  Record<string, readonly OrderEmailTemplate[]>
> = {
  "INITIAL->PENDING_CONFIRMATION": ["order.received", "order.staff_new"],
  "PENDING_CONFIRMATION->AWAITING_PAYMENT": ["order.payment_link"],
  "PENDING_CONFIRMATION->CONFIRMED_PAY_AT_STORE": [
    "order.confirmed_pay_at_store",
  ],
  "PENDING_CONFIRMATION->REJECTED": ["order.rejected"],
  "PENDING_CONFIRMATION->CANCELLED": ["order.cancelled"],
  "PENDING_CONFIRMATION->EXPIRED": ["order.expired"],
  "AWAITING_PAYMENT->PAID": ["order.paid"],
  "AWAITING_PAYMENT->EXPIRED": ["order.reservation_expired"],
  "AWAITING_PAYMENT->CANCELLED": ["order.cancelled"],
  "CONFIRMED_PAY_AT_STORE->PREPARING": [],
  "CONFIRMED_PAY_AT_STORE->EXPIRED": ["order.reservation_expired"],
  "CONFIRMED_PAY_AT_STORE->CANCELLED": ["order.cancelled"],
  "PAID->PREPARING": [],
  "PAID->CANCELLED": ["order.cancelled"],
  "PREPARING->READY": ["order.ready"],
  "PREPARING->OUT_FOR_DELIVERY": ["order.out_for_delivery"],
  "PREPARING->CANCELLED": ["order.cancelled"],
  "READY->COMPLETED": [],
  "READY->CANCELLED": ["order.cancelled"],
  "OUT_FOR_DELIVERY->COMPLETED": [],
  "OUT_FOR_DELIVERY->CANCELLED": ["order.cancelled"],
  "CANCELLED->REFUNDED": [],
  "EXPIRED->PENDING_CONFIRMATION": [],
};

/**
 * Returns the list of order e-mail templates to enqueue for a given transition (F3a-02 AC-13).
 */
export function emailsForTransition(
  from: OrderStatus | null,
  to: OrderStatus,
): readonly OrderEmailTemplate[] {
  const key = `${from ?? "INITIAL"}->${to}`;
  const templates = ORDER_TRANSITION_EMAIL_MAP[key];
  if (!templates) {
    throw new Error(`Unmapped order transition in emailsForTransition: ${key}`);
  }
  return templates;
}

/**
 * Returns true when an order transition triggers the optional staff Web Push job
 * (`notifications.send_push`), reusing the exact same point as `order.staff_new` (F3a-08).
 */
export function shouldEnqueueOrderPush(
  from: OrderStatus | null,
  to: OrderStatus,
): boolean {
  return from === null && to === "PENDING_CONFIRMATION";
}

/**
 * Normalizes a Brazilian phone number to `55 + DDD + digits` for `https://wa.me/...` links (F3a-02 AC-14).
 * Accepts 10–11 local digits (or 12–13 digits already prefixed with `55`).
 */
export function toWhatsAppNumber(
  phone: string,
): Result<string, { code: "ValidationError"; message: string }> {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10 || digits.length === 11) {
    return ok(`55${digits}`);
  }
  if (
    (digits.length === 12 || digits.length === 13) &&
    digits.startsWith("55")
  ) {
    return ok(digits);
  }
  return err({
    code: "ValidationError",
    message: "Número de telefone inválido para WhatsApp.",
  });
}
