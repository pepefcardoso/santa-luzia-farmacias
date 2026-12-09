"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { err, isErr, isOk, ok } from "@/lib/result";
import { getAvailableDeliverySlots } from "@/modules/fulfillment/queries";
import { withStaffAction } from "@/modules/identity/commands";
import {
  buildWhatsAppShareLink,
  cancelOrder,
  completeOrder,
  confirmOrder,
  markOrderEnteredInTrier,
  markOrderInvoicedInTrier,
  markOutForDelivery,
  markReady,
  recordDeliveryAttemptFailed,
  recordStorePayment,
  rejectOrder,
  reopenOrder,
  rescheduleDelivery,
  resendPaymentLinkEmail,
  revealOrderCpf,
  revertOrderFiscalStatus,
  reviseOrder,
  startPreparing,
} from "@/modules/orders/commands";
import {
  ADMIN_ORDER_TABS,
  isValidNfeAccessKey,
  optionalDeliveryNoteSchema,
  ORDER_REASON_CODES,
  requiredDeliveryAttemptNoteSchema,
  STORE_PAYMENT_METHODS,
  type OrderStatus,
} from "@/modules/orders/dto";
import { listStaffOrders } from "@/modules/orders/queries";

const ORDER_STATUS_SCHEMA = z.enum([
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "CONFIRMED_PAY_AT_STORE",
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
  "COMPLETED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
  "REFUNDED",
]);

const ORDER_NUMBER_SCHEMA = z
  .string()
  .trim()
  .regex(/^SL-\d{6,}$/, "Número de pedido inválido.");

function revalidateOrderPaths(orderNumber: string) {
  revalidatePath("/admin");
  revalidatePath("/admin/pedidos");
  revalidatePath("/admin/entregas");
  revalidatePath(`/admin/pedidos/${orderNumber}`);
  revalidatePath(`/admin/pedidos/${orderNumber}/separacao`);
  revalidatePath(`/admin/pedidos/${orderNumber}/entrega`);
}

const searchStaffOrdersFormSchema = z.object({
  unitId: z.uuid("Unidade inválida.").optional(),
  tab: z.enum(ADMIN_ORDER_TABS).default("pending"),
  query: z.string().trim().max(80).optional(),
  dateFrom: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inicial inválida.")
    .optional(),
  dateTo: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Data final inválida.")
    .optional(),
  fiscalPendingOnly: z.boolean().optional().default(false),
  cursor: z.string().optional(),
});

/**
 * PII-safe search action for `/admin/pedidos` (Invariante 12):
 * Executes name/phone/number search via POST Server Action so phone/name never appear in URLs.
 */
export const searchStaffOrdersAction = withStaffAction(
  "order.view_unit",
  searchStaffOrdersFormSchema,
  async ({ actor, input }) => {
    return listStaffOrders(actor, {
      unitId: input.unitId,
      tab: input.tab,
      query: input.query || undefined,
      dateFrom: input.dateFrom || undefined,
      dateTo: input.dateTo || undefined,
      fiscalPendingOnly: input.fiscalPendingOnly,
      cursor: input.cursor || undefined,
    });
  },
  {
    entityType: "order",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const confirmOrderFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
});

export const confirmOrderAction = withStaffAction(
  "order.confirm_or_adjust",
  confirmOrderFormSchema,
  async ({ actor, input }) => {
    const res = await confirmOrder(actor, input.orderId, {
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const adjustmentLineSchema = z.object({
  itemId: z.uuid("Item inválido."),
  newQuantity: z.number().int().min(0),
});

const reviseOrderFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
  reasonCode: z.enum(ORDER_REASON_CODES),
  note: z.string().trim().max(200).optional(),
  adjustments: z.array(adjustmentLineSchema).min(1, "Informe ao menos um ajuste."),
  confirmAfter: z.boolean().optional().default(false),
});

export const reviseOrderAction = withStaffAction(
  "order.confirm_or_adjust",
  reviseOrderFormSchema,
  async ({ actor, input }) => {
    const revised = await reviseOrder(actor, {
      orderId: input.orderId,
      expectedRevision: input.expectedRevision,
      expectedStatus: input.expectedStatus as OrderStatus,
      reasonCode: input.reasonCode,
      note: input.note || undefined,
      adjustments: input.adjustments,
    });

    if (isErr(revised)) {
      return revised;
    }

    if (input.confirmAfter) {
      const confirmed = await confirmOrder(actor, input.orderId, {
        expectedStatus: "PENDING_CONFIRMATION",
        expectedRevision: revised.value.revision,
      });
      revalidateOrderPaths(input.orderNumber);
      return confirmed;
    }

    revalidateOrderPaths(input.orderNumber);
    return revised;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const rejectOrderFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
  reasonCode: z.enum(ORDER_REASON_CODES),
  note: z.string().trim().max(200).optional(),
});

export const rejectOrderAction = withStaffAction(
  "order.confirm_or_adjust",
  rejectOrderFormSchema,
  async ({ actor, input }) => {
    const res = await rejectOrder(actor, {
      orderId: input.orderId,
      reasonCode: input.reasonCode,
      note: input.note || undefined,
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const startPreparingFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
});

export const startPreparingAction = withStaffAction(
  "order.update_fulfillment",
  startPreparingFormSchema,
  async ({ actor, input }) => {
    const res = await startPreparing(actor, input.orderId, {
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const markReadyFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
});

export const markReadyAction = withStaffAction(
  "order.update_fulfillment",
  markReadyFormSchema,
  async ({ actor, input }) => {
    const res = await markReady(actor, input.orderId, {
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const completeOrderFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
  paymentMethod: z.enum(STORE_PAYMENT_METHODS).optional(),
  amountCents: z.coerce.number().int().min(1).optional(),
});

export const completeOrderAction = withStaffAction(
  "order.update_fulfillment",
  completeOrderFormSchema,
  async ({ actor, input }) => {
    if (input.paymentMethod && input.amountCents !== undefined) {
      const paid = await recordStorePayment(actor, {
        orderId: input.orderId,
        method: input.paymentMethod,
        amountCents: input.amountCents,
        expectedStatus: input.expectedStatus as OrderStatus,
        expectedRevision: input.expectedRevision,
      });
      if (isErr(paid)) {
        return paid;
      }
    }

    const completed = await completeOrder(actor, input.orderId, {
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(completed)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return completed;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const cancelOrderFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
  reasonCode: z.enum(ORDER_REASON_CODES),
  note: z.string().trim().max(200).optional(),
  returnStock: z.boolean().optional(),
});

export const cancelOrderAction = withStaffAction(
  "order.confirm_or_adjust",
  cancelOrderFormSchema,
  async ({ actor, input }) => {
    const res = await cancelOrder(actor, {
      orderId: input.orderId,
      reasonCode: input.reasonCode,
      note: input.note || undefined,
      returnStock: input.returnStock,
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const reopenOrderFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
});

export const reopenOrderAction = withStaffAction(
  "order.reopen_expired",
  reopenOrderFormSchema,
  async ({ actor, input }) => {
    const res = await reopenOrder(actor, input.orderId, {
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
      return ok(res.value);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

// ---------------------------------------------------------------------------
// Trier Fiscal Track & Audited CPF Reveal Actions (F3a-05)
// ---------------------------------------------------------------------------

const markOrderEnteredFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  trierSaleNumber: z
    .string()
    .trim()
    .min(1, "Informe o número da venda no Trier.")
    .max(60, "Número da venda muito longo."),
});

export const markOrderEnteredAction = withStaffAction(
  "order.record_trier",
  markOrderEnteredFormSchema,
  async ({ actor, input }) => {
    const res = await markOrderEnteredInTrier(actor, {
      orderId: input.orderId,
      trierSaleNumber: input.trierSaleNumber,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const markOrderInvoicedFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  trierInvoiceNumber: z
    .string()
    .trim()
    .min(1, "Informe o número da nota fiscal.")
    .max(60, "Número da nota fiscal muito longo."),
  trierInvoiceKey: z
    .string()
    .trim()
    .max(64, "Chave de acesso inválida.")
    .transform((v) => (v === "" ? undefined : v))
    .optional()
    .refine(
      (v) => v === undefined || isValidNfeAccessKey(v),
      "Chave de acesso da NF inválida (44 dígitos com dígito verificador válido).",
    ),
});

export const markOrderInvoicedAction = withStaffAction(
  "order.record_trier",
  markOrderInvoicedFormSchema,
  async ({ actor, input }) => {
    const res = await markOrderInvoicedInTrier(actor, {
      orderId: input.orderId,
      trierInvoiceNumber: input.trierInvoiceNumber,
      trierInvoiceKey: input.trierInvoiceKey,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const revertOrderFiscalFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo para voltar o status fiscal (mínimo 3 caracteres).")
    .max(200, "Motivo muito longo."),
});

export const revertOrderFiscalAction = withStaffAction(
  "order.record_trier",
  revertOrderFiscalFormSchema,
  async ({ actor, input }) => {
    const res = await revertOrderFiscalStatus(actor, {
      orderId: input.orderId,
      reason: input.reason,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const revealOrderCpfFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  unitId: z.uuid("Unidade inválida."),
});

export const revealOrderCpfAction = withStaffAction(
  "order.record_trier",
  revealOrderCpfFormSchema,
  async ({ actor, input }) => {
    return revealOrderCpf(actor, { orderId: input.orderId });
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

// ---------------------------------------------------------------------------
// Online Payment Link Resend & WhatsApp Share Actions (F3b-02)
// ---------------------------------------------------------------------------

const paymentLinkActionSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
});

export const resendPaymentLinkEmailAction = withStaffAction(
  "order.resend_payment_link",
  paymentLinkActionSchema,
  async ({ actor, input }) => {
    const res = await resendPaymentLinkEmail(actor, input.orderId);
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

export const buildWhatsAppPaymentLinkAction = withStaffAction(
  "order.resend_payment_link",
  paymentLinkActionSchema,
  async ({ actor, input }) => {
    return buildWhatsAppShareLink(actor, input.orderId, "pay");
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

// ---------------------------------------------------------------------------
// Delivery Operations Actions (F3d-04)
// Notice: `getUnitId` is intentionally omitted on order-id mutations so cross-unit
// staff with a forged orderId/unitId always receive `NotFound` (404) from the
// domain command rather than leaking existence via `Forbidden` (AC-4).
// ---------------------------------------------------------------------------

const markOutForDeliveryFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
  dispatchNote: optionalDeliveryNoteSchema.optional(),
});

export const markOutForDeliveryAction = withStaffAction(
  "order.update_fulfillment",
  markOutForDeliveryFormSchema,
  async ({ actor, input }) => {
    const res = await markOutForDelivery(actor, input.orderId, {
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
      dispatchNote: input.dispatchNote,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    audit: false,
  },
);

const recordDeliveryAttemptFailedFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
  note: requiredDeliveryAttemptNoteSchema,
});

export const recordDeliveryAttemptFailedAction = withStaffAction(
  "order.update_fulfillment",
  recordDeliveryAttemptFailedFormSchema,
  async ({ actor, input }) => {
    const res = await recordDeliveryAttemptFailed(actor, {
      orderId: input.orderId,
      note: input.note,
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    audit: false,
  },
);

const rescheduleDeliveryFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  expectedStatus: ORDER_STATUS_SCHEMA,
  expectedRevision: z.coerce.number().int().min(0),
  slotDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Data da janela inválida."),
  starts: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário inicial inválido."),
  ends: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário final inválido."),
});

export const rescheduleDeliveryAction = withStaffAction(
  "order.update_fulfillment",
  rescheduleDeliveryFormSchema,
  async ({ actor, input }) => {
    const res = await rescheduleDelivery(actor, {
      orderId: input.orderId,
      slot: {
        date: input.slotDate,
        starts: input.starts,
        ends: input.ends,
      },
      expectedStatus: input.expectedStatus as OrderStatus,
      expectedRevision: input.expectedRevision,
    });
    if (isOk(res)) {
      revalidateOrderPaths(input.orderNumber);
    }
    return res;
  },
  {
    entityType: "order",
    getEntityId: (input) => input.orderId,
    audit: false,
  },
);

const listRescheduleSlotsFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
});

export const getAvailableSlotsForRescheduleAction = withStaffAction(
  "order.update_fulfillment",
  listRescheduleSlotsFormSchema,
  async ({ actor, input }) => {
    if (!actor.isAdmin && !actor.unitIds.includes(input.unitId)) {
      return err({ code: "NotFound", message: "Unidade não encontrada." });
    }
    const data = await getAvailableDeliverySlots(input.unitId);
    return ok({
      deliveryEnabled: data.deliveryEnabled,
      slots: data.slots.map((s) => ({
        date: s.date,
        starts: s.starts,
        ends: s.ends,
        capacity: s.capacity,
        bookedCount: s.bookedCount,
        remainingCapacity: s.remainingCapacity,
      })),
    });
  },
  {
    entityType: "delivery_slot",
    audit: false,
  },
);
