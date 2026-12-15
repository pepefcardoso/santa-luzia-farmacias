import { z } from "zod";
import type { PublicProductImageDto } from "@/modules/catalog/dto";
import {
  deliveryAddressSnapshotSchema,
  type DeliveryAddressSnapshot,
} from "@/modules/fulfillment/dto";
import type { CustomerAddressDto } from "@/modules/identity/dto";
import type {
  AvailabilityStatus,
  CommitShortfallItem,
  InsufficientStockItem,
} from "@/modules/inventory/dto";
import {
  ADMIN_ORDER_TABS,
  type AdminOrderTab,
  type OrderSlaStatusDto,
} from "./admin-helpers";
import { VALID_UNIT_SLUGS, type CartUnitSlug } from "./cart";
import { isValidCpf, isValidNfeAccessKey } from "./fiscal";
import type {
  FiscalStatus,
  FulfillmentType,
  OrderActorType,
  OrderStatus,
  PaymentMode,
} from "./schema";

export type {
  FiscalStatus,
  FulfillmentType,
  OrderActorType,
  OrderStatus,
  PaymentMode,
};

export const ORDER_REASON_CODES = [
  "out_of_stock",
  "damaged",
  "customer_request",
  "no_show",
  "other",
] as const;

export type OrderReasonCode = (typeof ORDER_REASON_CODES)[number];

export const STORE_PAYMENT_METHODS = [
  "cash",
  "pix",
  "debit_card",
  "credit_card",
] as const;

export type StorePaymentMethod = (typeof STORE_PAYMENT_METHODS)[number];

export const ORDER_LIST_GROUPS = [
  "pending",
  "active",
  "ready",
  "completed",
  "cancelled",
  "all",
] as const;

export type OrderListGroup = (typeof ORDER_LIST_GROUPS)[number];

/**
 * Strict input schema for `createOrder` (F3a-01 AC-13):
 * Price, name, and totals are NEVER accepted from the caller.
 */
export const createOrderInputSchema = z
  .object({
    unitId: z.uuid("Unidade inválida."),
    fulfillmentType: z.enum(["pickup", "delivery"]),
    paymentMode: z.enum(["online", "pay_at_store"]),
    contact: z
      .object({
        name: z.string().trim().min(2, "Informe seu nome.").max(120),
        email: z
          .string()
          .trim()
          .toLowerCase()
          .pipe(z.email("E-mail inválido.")),
        phone: z.string().trim().min(8, "Informe um telefone válido.").max(30),
      })
      .strict(),
    note: z.string().trim().max(300).optional(),
    invoiceCpf: z
      .string()
      .trim()
      .transform((v) => (v === "" ? undefined : v))
      .optional()
      .refine(
        (v) => v === undefined || isValidCpf(v),
        "CPF inválido. Confira os 11 dígitos ou deixe em branco.",
      ),
    items: z
      .array(
        z
          .object({
            productId: z.uuid("Produto inválido."),
            quantity: z
              .number()
              .int("Quantidade deve ser inteira.")
              .min(1, "Quantidade mínima é 1.")
              .max(999, "Quantidade inválida."),
          })
          .strict(),
      )
      .min(1, "Informe pelo menos um item.")
      .max(200),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, "Chave de idempotência inválida.")
      .max(128),
    /**
     * Server-resolved delivery metadata passed from `placeOrder` after `quoteDelivery` (F3d-03).
     * Never accepted from untrusted client payloads (see `placeOrderInputSchema`).
     */
    delivery: z
      .object({
        addressSnapshot: deliveryAddressSnapshotSchema,
        distanceM: z.number().int().min(0),
        shippingCents: z.number().int().min(0),
        approx: z.boolean(),
        slot: z
          .object({
            date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data da janela inválida."),
            starts: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário inicial inválido."),
            ends: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário final inválido."),
          })
          .strict(),
        savedAddressId: z.uuid().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type CreateOrderInput = z.infer<typeof createOrderInputSchema>;

const ORDER_STATUS_ENUM = z.enum([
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

export const reviseOrderInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    expectedRevision: z.number().int().min(0),
    expectedStatus: ORDER_STATUS_ENUM.optional(),
    reasonCode: z.enum(ORDER_REASON_CODES),
    note: z.string().trim().max(200).optional(),
    adjustments: z
      .array(
        z
          .object({
            itemId: z.uuid("Item inválido."),
            newQuantity: z.number().int().min(0),
          })
          .strict(),
      )
      .min(1, "Informe pelo menos um ajuste."),
  })
  .strict();

export type ReviseOrderInput = z.infer<typeof reviseOrderInputSchema>;

export const rejectOrderInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    reasonCode: z.enum(ORDER_REASON_CODES),
    note: z.string().trim().max(200).optional(),
    expectedStatus: ORDER_STATUS_ENUM.optional(),
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict();

export type RejectOrderInput = z.infer<typeof rejectOrderInputSchema>;

export const cancelOrderInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    reasonCode: z.enum(ORDER_REASON_CODES),
    note: z.string().trim().max(200).optional(),
    returnStock: z.boolean().optional(),
    expectedStatus: ORDER_STATUS_ENUM.optional(),
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict();

export type CancelOrderInput = z.infer<typeof cancelOrderInputSchema>;

export const recordStorePaymentInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    method: z.enum(STORE_PAYMENT_METHODS),
    amountCents: z.number().int().min(1),
    expectedStatus: ORDER_STATUS_ENUM.optional(),
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict();

export type RecordStorePaymentInput = z.infer<
  typeof recordStorePaymentInputSchema
>;

export const listOrdersInputSchema = z.object({
  unitId: z.uuid("Unidade inválida.").optional(),
  group: z.enum(ORDER_LIST_GROUPS).default("all"),
  cursor: z.string().optional(),
  query: z.string().trim().max(80).optional(),
  limit: z.number().int().min(1).max(100).default(25),
});

export type ListOrdersInput = z.input<typeof listOrdersInputSchema>;

export interface OrderItemDto {
  id: string;
  productId: string;
  nameSnapshot: string;
  eanSnapshot: string | null;
  trierCodeSnapshot: string | null;
  unitPriceCents: number;
  originalQuantity: number;
  quantity: number;
  lineTotalCents: number;
  unavailableReason: string | null;
}

export interface OrderStatusHistoryDto {
  id: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorType: OrderActorType;
  actorId: string | null;
  note: string | null;
  createdAt: string;
}

export interface OrderRevisionDto {
  id: string;
  revisionNo: number;
  actorId: string | null;
  reason: string;
  totalBeforeCents: number;
  totalAfterCents: number;
  createdAt: string;
}

export interface OrderDto {
  id: string;
  number: string;
  publicId: string;
  unitId: string;
  customerId: string | null;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  status: OrderStatus;
  fiscalStatus: FiscalStatus;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  refundedCents: number;
  storePaymentMethod: string | null;
  storePaymentAmountCents: number | null;
  storePaymentRecordedAt: string | null;
  customerNote: string | null;
  deliveryAddress: DeliveryAddressSnapshot | Record<string, unknown> | null;
  deliveryDistanceM: number | null;
  deliverySlotStart: string | null;
  deliverySlotEnd: string | null;
  deliveryApprox: boolean;
  expiresAt: string | null;
  confirmedAt: string | null;
  paidAt: string | null;
  readyAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  items: OrderItemDto[];
}

export interface OrderDetailDto extends OrderDto {
  history: OrderStatusHistoryDto[];
  revisions: OrderRevisionDto[];
}

export interface OrderSummaryDto {
  id: string;
  number: string;
  unitId: string;
  status: OrderStatus;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  totalCents: number;
  revision: number;
  createdAt: string;
  expiresAt: string | null;
}

export interface MarkReadyResult {
  order: OrderDto;
  shortfall: CommitShortfallItem[];
}

export type OrderErrorCode =
  | "NotFound"
  | "Forbidden"
  | "ValidationError"
  | "IdempotencyConflict"
  | "PaymentMethodUnavailable"
  | "FulfillmentUnavailable"
  | "SlotUnavailable"
  | "EmptyOrder"
  | "InvalidTransition"
  | "StaleTransition"
  | "InsufficientStock"
  | "PaymentRequired"
  | "CheckoutDisabled"
  | "CartChanged"
  | "RateLimited";

export interface OrderError {
  code: OrderErrorCode;
  message: string;
  insufficientItems?: InsufficientStockItem[];
  retryAfterSeconds?: number;
  changedByName?: string;
}

// ---------------------------------------------------------------------------
// Staff Order Panel DTOs (F3a-04)
// ---------------------------------------------------------------------------

const DATE_YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const listStaffOrdersInputSchema = z.object({
  unitId: z.uuid("Unidade inválida.").optional(),
  tab: z.enum(ADMIN_ORDER_TABS).default("pending"),
  query: z.string().trim().max(80).optional(),
  dateFrom: z
    .string()
    .trim()
    .regex(DATE_YMD_REGEX, "Data inicial inválida.")
    .optional(),
  dateTo: z
    .string()
    .trim()
    .regex(DATE_YMD_REGEX, "Data final inválida.")
    .optional(),
  fiscalPendingOnly: z.boolean().optional().default(false),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(25),
});

export type ListStaffOrdersInput = z.input<typeof listStaffOrdersInputSchema>;

/**
 * Staff order queue card DTO (F3a-04 AC-10):
 * NEVER contains `contactEmail`, `contactPhone`, or full `contactName`.
 */
export interface StaffOrderListItemDto {
  id: string;
  number: string;
  unitId: string;
  unitShortName: string;
  status: OrderStatus;
  statusLabel: string;
  fiscalStatus: FiscalStatus;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  customerFirstName: string;
  itemCount: number;
  totalCents: number;
  revision: number;
  createdAt: string;
  expiresAt: string | null;
  sla: OrderSlaStatusDto;
}

export type StaffOrderTabCountsDto = Record<AdminOrderTab, number>;

export interface StaffOrderListPageDto {
  items: StaffOrderListItemDto[];
  nextCursor: string | null;
  counts: StaffOrderTabCountsDto;
  fiscalPendingCount: number;
}

export interface StaffOrderAllowedActionsDto {
  canConfirm: boolean;
  canRevise: boolean;
  canAdjustAndConfirm: boolean;
  canReject: boolean;
  canStartPreparing: boolean;
  canMarkReady: boolean;
  canMarkOutForDelivery: boolean;
  canRecordDeliveryAttemptFailed: boolean;
  canRescheduleDelivery: boolean;
  canRecordStorePayment: boolean;
  canComplete: boolean;
  canCancel: boolean;
  canCancelRequiresManager: boolean;
  canReopen: boolean;
  canRecordTrier: boolean;
  canResendPaymentLink: boolean;
  canRefund: boolean;
}

export interface StaffOrderHistoryEntryDto extends OrderStatusHistoryDto {
  actorName: string;
  entryKind?: "status_change" | "delivery_attempt_failed";
  attemptNumber?: number;
}

export interface StaffOrderRevisionItemDiffDto {
  itemId: string;
  nameSnapshot: string;
  qtyBefore: number;
  qtyAfter: number;
  lineTotalBeforeCents: number;
  lineTotalAfterCents: number;
}

export interface StaffOrderRevisionEntryDto extends OrderRevisionDto {
  actorName: string;
  itemDiffs: StaffOrderRevisionItemDiffDto[];
}

export interface StaffOrderContactDto {
  name: string;
  email: string;
  phone: string;
  whatsappNumber: string | null;
}

/**
 * Staff order detail DTO for `/admin/pedidos/[number]` (F3a-04).
 * Contact info is returned ONLY for authorized unit staff operating this order (AC-10).
 */
export interface StaffOrderDetailDto {
  id: string;
  number: string;
  unitId: string;
  unitName: string;
  unitShortName: string;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  status: OrderStatus;
  statusLabel: string;
  fiscalStatus: FiscalStatus;
  trierSaleNumber: string | null;
  trierInvoiceNumber: string | null;
  trierInvoiceKey: string | null;
  hasInvoiceCpf: boolean;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  refundedCents: number;
  storePaymentMethod: string | null;
  storePaymentAmountCents: number | null;
  storePaymentRecordedAt: string | null;
  customerNote: string | null;
  deliveryAddress: DeliveryAddressSnapshot | Record<string, unknown> | null;
  deliveryDistanceM: number | null;
  deliverySlotStart: string | null;
  deliverySlotEnd: string | null;
  deliveryApprox: boolean;
  deliveryAttemptsCount: number;
  dispatchNote: string | null;
  expiresAt: string | null;
  confirmedAt: string | null;
  paidAt: string | null;
  readyAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  sla: OrderSlaStatusDto;
  contact: StaffOrderContactDto;
  allowedActions: StaffOrderAllowedActionsDto;
  items: OrderItemDto[];
  history: StaffOrderHistoryEntryDto[];
  revisions: StaffOrderRevisionEntryDto[];
}

export interface AdminOrderUnitCounterDto {
  unitId: string;
  pendingCount: number;
  preparingCount: number;
}

export const ORDER_ACCESS_SCOPES = ["view", "pay"] as const;
export type OrderAccessScope = (typeof ORDER_ACCESS_SCOPES)[number];

export const PUBLIC_ORDER_ID_REGEX = /^[A-Za-z0-9_-]{16,40}$/;
export const ACCESS_TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/;

/**
 * Order viewer resolved from signed `sl_oa` cookie or authenticated customer owner (F3a-02).
 * Intentionally lives in `modules/orders` — never enters `modules/identity`.
 */
export interface OrderViewer {
  orderId: string;
  publicId: string;
  scopes: OrderAccessScope[];
  via: "token" | "customer";
}

export interface PublicOrderItemDto {
  id: string;
  nameSnapshot: string;
  unitPriceCents: number;
  originalQuantity: number;
  quantity: number;
  lineTotalCents: number;
  unavailableReasonLabel: string | null;
}

export interface PublicOrderTimelineEntryDto {
  status: OrderStatus;
  label: string;
  createdAt: string;
}

/**
 * Strictly sanitized public order DTO for `/pedido/[publicId]` (F3a-02 AC-5).
 * NEVER includes `trier_*`, `customerNote`, internal notes, `idempotencyKey`, or `requestHash`.
 */
export interface PublicOrderDto {
  publicId: string;
  number: string;
  status: OrderStatus;
  statusLabel: string;
  isTerminal: boolean;
  canCancel: boolean;
  fulfillmentType: FulfillmentType;
  paymentMode: PaymentMode;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  deliveryAddressMasked: string | null;
  deliverySlotStart: string | null;
  deliverySlotEnd: string | null;
  expiresAt: string | null;
  pickupHoldHours: number;
  createdAt: string;
  unit: {
    name: string;
    addressLine: string;
    neighborhood: string;
    city: string;
    state: string;
    phone: string;
    whatsapp: string;
  };
  items: PublicOrderItemDto[];
  timeline: PublicOrderTimelineEntryDto[];
}

/**
 * Strictly sanitized summary DTO for `/pagar/[publicId]` (F3b-02).
 * Contains only order number, item quantities/totals, total in cents, link deadline, and unit contact.
 */
export interface PayPageOrderDto {
  orderId: string;
  publicId: string;
  number: string;
  status: OrderStatus;
  totalCents: number;
  expiresAt: string;
  items: Array<{
    id: string;
    nameSnapshot: string;
    quantity: number;
    lineTotalCents: number;
  }>;
  unit: {
    name: string;
    phone: string;
    whatsapp: string;
  };
}

/**
 * Context loaded at send time by the `notifications.send_email` job handler (F3a-02).
 */
export interface OrderEmailContextDto {
  orderId: string;
  number: string;
  publicId: string;
  unitId: string;
  unitName: string;
  unitPhone: string;
  unitWhatsapp: string;
  contactName: string;
  contactEmail: string;
  fulfillmentType: FulfillmentType;
  status: OrderStatus;
  shippingCents: number;
  totalCents: number;
  deliveryAddressMasked: string | null;
  deliverySlotStart: string | null;
  deliverySlotEnd: string | null;
  pickupHoldHours: number;
  expiresAt: string | null;
  reasonCode: OrderReasonCode | null;
  revision: number;
}

export {
  ADMIN_ORDER_TABS,
  ADMIN_TAB_LABELS_PT,
  ADMIN_TAB_STATUSES,
  computeOrderSlaStatus,
  extractCustomerFirstName,
  FISCAL_STATUS_LABELS_PT,
  formatBusinessMinutesPt,
  FULFILLMENT_TYPE_LABELS_PT,
  getAdminTabForStatus,
  ORDER_SOUND_STORAGE_KEY,
  orderSoundPreferenceSchema,
  parseOrderSoundPreference,
  PAYMENT_MODE_LABELS_PT,
  serializeOrderSoundPreference,
  STORE_PAYMENT_METHOD_LABELS_PT,
  type AdminOrderTab,
  type OrderSlaLevel,
  type OrderSlaStatusDto,
} from "./admin-helpers";
export {
  ORDER_REASON_LABELS_PT,
  ORDER_STATUS_LABELS_PT,
  toWhatsAppNumber,
} from "./notifications";

// ---------------------------------------------------------------------------
// Cart Quoting & Checkout DTOs (F3a-03)
// ---------------------------------------------------------------------------

export const BR_PHONE_REGEX = /^(?:\+?55\s?)?\(?\d{2}\)?[\s.-]?\d{4,5}[\s.-]?\d{4}$/;

export function isValidBrazilPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  const normalized =
    digits.length >= 12 && digits.startsWith("55") ? digits.slice(2) : digits;
  return normalized.length === 10 || normalized.length === 11;
}

export const quoteCartInputSchema = z
  .object({
    unitSlug: z.enum(VALID_UNIT_SLUGS, "Unidade inválida."),
    items: z
      .array(
        z
          .object({
            productId: z.uuid("Produto inválido."),
            qty: z.number().int("Quantidade inválida.").min(1).max(999),
            /**
             * Optional last price seen in UI ONLY for detecting price changes;
             * NEVER used for computing totals.
             */
            knownUnitPriceCents: z.number().int().nonnegative().optional(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();

export type QuoteCartInput = z.infer<typeof quoteCartInputSchema>;

export type CartQuoteWarningCode =
  | "PRODUCT_REMOVED"
  | "OUT_OF_STOCK"
  | "MAX_QTY_EXCEEDED"
  | "PRICE_CHANGED"
  | "STORE_DISABLED"
  | "CHECKOUT_DISABLED"
  | "UNIT_TEMPORARILY_CLOSED"
  | "MIN_AMOUNT_NOT_MET"
  | "MAX_ITEMS_EXCEEDED";

export interface CartQuoteWarningDto {
  code: CartQuoteWarningCode;
  productId?: string;
  message: string;
  blocking: boolean;
}

export interface CartQuoteLineDto {
  productId: string;
  slug: string;
  name: string;
  primaryImage: PublicProductImageDto | null;
  priceCents: number;
  effectivePriceCents: number;
  hasActivePromo: boolean;
  requestedQty: number;
  maxQty: number;
  availability: AvailabilityStatus;
  availabilityLabel: string;
  lineTotalCents: number;
  priceChanged: boolean;
}

export interface CartQuoteUnitStatusDto {
  unitId: string;
  unitSlug: CartUnitSlug;
  unitName: string;
  unitShortName: string;
  addressLine: string;
  neighborhood: string;
  city: string;
  state: string;
  phone: string;
  whatsapp: string;
  storeEnabled: boolean;
  checkoutEnabled: boolean;
  temporarilyClosed: boolean;
  isOpenNow: boolean;
  nextOpening: string | null;
}

export interface CartQuoteDto {
  unit: CartQuoteUnitStatusDto;
  lines: CartQuoteLineDto[];
  warnings: CartQuoteWarningDto[];
  subtotalCents: number;
  totalCents: number;
  minAmountCents: number;
  maxItemsPerOrder: number;
  distinctItemCount: number;
  canCheckout: boolean;
}

/**
 * Checkout submission schema (F3a-03):
 * Intentionally strips any unknown/client-tampered fields (such as `priceCents`, AC-1).
 */
export const placeOrderInputSchema = z
  .object({
    unitSlug: z.enum(VALID_UNIT_SLUGS, "Unidade inválida."),
    fulfillmentType: z.enum(["pickup", "delivery"]),
    paymentMode: z.enum(["pay_at_store", "online"]),
    contact: z.object({
      name: z
        .string()
        .trim()
        .min(2, "Informe seu nome completo.")
        .max(120, "Nome muito longo."),
      email: z
        .string()
        .trim()
        .toLowerCase()
        .pipe(z.email("Informe um e-mail válido.")),
      phone: z
        .string()
        .trim()
        .min(10, "Informe um telefone com DDD (ex.: (48) 99999-1234).")
        .max(30, "Telefone muito longo.")
        .refine(
          isValidBrazilPhone,
          "Informe um telefone brasileiro válido com DDD (10 ou 11 dígitos).",
        ),
    }),
    note: z
      .string()
      .trim()
      .max(200, "A observação pode ter no máximo 200 caracteres.")
      .optional(),
    invoiceCpf: z
      .string()
      .trim()
      .max(20, "CPF inválido.")
      .transform((v) => (v === "" ? undefined : v))
      .optional()
      .refine(
        (v) => v === undefined || isValidCpf(v),
        "CPF inválido. Confira os 11 dígitos ou deixe em branco.",
      ),
    acceptInvoiceCpfConsent: z.boolean().optional().default(false),
    acceptTerms: z
      .boolean()
      .refine(
        (v) => v === true,
        "Você precisa aceitar os Termos de Uso e a Política de Privacidade para continuar.",
      ),
    items: z
      .array(
        z.object({
          productId: z.uuid("Produto inválido."),
          qty: z
            .number()
            .int("Quantidade deve ser inteira.")
            .min(1, "Quantidade mínima é 1.")
            .max(999, "Quantidade inválida."),
        }),
      )
      .min(1, "Seu carrinho está vazio.")
      .max(200),
    idempotencyKey: z.uuid("Chave de idempotência inválida."),
    /**
     * Delivery selection for `fulfillmentType === "delivery"` (F3d-03).
     * Strips any client-tampered fee/distance/approx/street/city fields (AC-3).
     */
    delivery: z
      .object({
        savedAddressId: z.uuid("Endereço salvo inválido.").optional(),
        address: z
          .object({
            cep: z
              .string()
              .trim()
              .min(8, "Informe um CEP válido.")
              .max(12, "CEP inválido."),
            number: z
              .string()
              .trim()
              .min(1, "Informe o número do endereço.")
              .max(30, "Número muito longo."),
            complement: z
              .string()
              .trim()
              .max(100, "Complemento muito longo.")
              .optional()
              .transform((v) => (v && v.length > 0 ? v : undefined)),
            reference: z
              .string()
              .trim()
              .max(200, "Referência muito longa.")
              .optional()
              .transform((v) => (v && v.length > 0 ? v : undefined)),
          })
          .optional(),
        slot: z.object({
          date: z
            .string()
            .trim()
            .regex(/^\d{4}-\d{2}-\d{2}$/, "Data da janela inválida."),
          starts: z
            .string()
            .trim()
            .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário inicial da janela inválido."),
          ends: z
            .string()
            .trim()
            .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horário final da janela inválido."),
        }),
      })
      .optional(),
    /** Honeypot field — must stay empty for real users (AC-7). */
    website: z.string().max(200).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.invoiceCpf && !data.acceptInvoiceCpfConsent) {
      ctx.addIssue({
        code: "custom",
        path: ["acceptInvoiceCpfConsent"],
        message:
          "Confirme o consentimento específico para incluir o CPF na nota fiscal.",
      });
    }
    if (data.fulfillmentType === "delivery") {
      if (!data.delivery) {
        ctx.addIssue({
          code: "custom",
          path: ["delivery"],
          message: "Informe o endereço e a janela de entrega.",
        });
      } else if (!data.delivery.savedAddressId && !data.delivery.address) {
        ctx.addIssue({
          code: "custom",
          path: ["delivery", "address"],
          message: "Selecione um endereço salvo ou informe o CEP e número.",
        });
      }
    }
  });

export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;

export interface PlaceOrderResultDto {
  orderId: string;
  orderNumber: string;
  publicId: string;
  redirectTo: string;
}

export interface CheckoutPageUnitDto {
  id: string;
  slug: CartUnitSlug;
  name: string;
  shortName: string;
  addressLine: string;
  neighborhood: string;
  city: string;
  state: string;
  phone: string;
  whatsapp: string;
  checkoutEnabled: boolean;
  temporarilyClosed: boolean;
  isOpenNow: boolean;
  nextOpening: string | null;
  minAmountCents: number;
  deliveryEnabled: boolean;
}

export interface CheckoutPageDataDto {
  storeEnabled: boolean;
  payAtStoreEnabled: boolean;
  onlinePixEnabled: boolean;
  onlinePaymentEnabled: boolean;
  units: CheckoutPageUnitDto[];
  prefill: {
    name: string;
    email: string;
    phone: string;
  } | null;
  savedAddresses: CustomerAddressDto[];
  legalVersions: {
    termsVersion: string;
    privacyVersion: string;
  };
  cpfRetentionDays: number;
}

// ---------------------------------------------------------------------------
// Trier Fiscal Track & CPF Reveal DTOs (F3a-05)
// ---------------------------------------------------------------------------

export const markOrderEnteredInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    trierSaleNumber: z
      .string()
      .trim()
      .min(1, "Informe o número da venda no Trier.")
      .max(60, "Número da venda muito longo."),
  })
  .strict();

export type MarkOrderEnteredInput = z.infer<typeof markOrderEnteredInputSchema>;

export const markOrderInvoicedInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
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
        "Chave de acesso da NF inválida (deve ter 44 dígitos com dígito verificador válido).",
      ),
  })
  .strict();

export type MarkOrderInvoicedInput = z.infer<
  typeof markOrderInvoicedInputSchema
>;

export const revertOrderFiscalInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    reason: z
      .string()
      .trim()
      .min(3, "Informe o motivo para voltar o status fiscal (mínimo 3 caracteres).")
      .max(200, "Motivo muito longo."),
  })
  .strict();

export type RevertOrderFiscalInput = z.infer<
  typeof revertOrderFiscalInputSchema
>;

export const revealOrderCpfInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
  })
  .strict();

export type RevealOrderCpfInput = z.infer<typeof revealOrderCpfInputSchema>;

export interface OrderFiscalDto {
  orderId: string;
  fiscalStatus: FiscalStatus;
  trierSaleNumber: string | null;
  trierInvoiceNumber: string | null;
  trierInvoiceKey: string | null;
}

export interface RevealedOrderCpfDto {
  orderId: string;
  cpfFormatted: string;
  cpfDigits: string;
}

export {
  canTransitionFiscalStatus,
  computeNfeCheckDigit,
  FISCAL_PENDING_ELIGIBLE_STATUSES,
  formatCpf,
  formatDeliveryAddressLine,
  formatNfeAccessKey,
  formatTrierLaunchText,
  getPreviousFiscalStatus,
  isValidCpf,
  isValidNfeAccessKey,
  MASKED_CPF,
  normalizeCpf,
  normalizeNfeAccessKey,
  type TrierLaunchItemInput,
  type TrierLaunchOrderInput,
} from "./fiscal";

export {
  addCartItem,
  CART_STORAGE_KEY,
  cartItemSchema,
  cartStateSchema,
  CHECKOUT_IDEMPOTENCY_STORAGE_KEY,
  countCartItems,
  createEmptyCart,
  MAX_CART_DISTINCT_ITEMS,
  MAX_CART_LINE_QTY,
  mergeCartItems,
  parseCartJson,
  removeCartItem,
  serializeCart,
  switchCartUnit,
  updateCartItemQty,
  VALID_UNIT_SLUGS,
  type CartItem,
  type CartState,
  type CartUnitSlug,
} from "./cart";

export {
  adminCustomerSearchSchema,
  ANONYMIZED_CONTACT_EMAIL,
  ANONYMIZED_CONTACT_NAME,
  buildContactDedupeKey,
  isAnonymizedContactEmail,
  MAX_ADMIN_CUSTOMERS_LIMIT,
  normalizeContactEmail,
  normalizeContactPhone,
  OPEN_ORDER_STATUSES_FOR_ERASURE,
  type AdminCustomerDetailDto,
  type AdminCustomerListDto,
  type AdminCustomerOrderSummaryDto,
  type AdminCustomerSearchInput,
  type AdminCustomerSummaryDto,
  type OrderPrivacyExportDto,
  type OrderPrivacyExportItemDto,
} from "./customer-contacts";

// ---------------------------------------------------------------------------
// Delivery Operations DTOs (F3d-04)
// ---------------------------------------------------------------------------

import { requiredDeliveryAttemptNoteSchema } from "./delivery-ops";

export const recordDeliveryAttemptFailedInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    note: requiredDeliveryAttemptNoteSchema,
    expectedStatus: ORDER_STATUS_ENUM.optional(),
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict();

export type RecordDeliveryAttemptFailedInput = z.input<
  typeof recordDeliveryAttemptFailedInputSchema
>;

export interface RecordDeliveryAttemptFailedResult {
  order: OrderDto;
  attemptCount: number;
}

export const rescheduleDeliveryInputSchema = z
  .object({
    orderId: z.uuid("Pedido inválido."),
    slot: z
      .object({
        date: z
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
      })
      .strict(),
    expectedStatus: ORDER_STATUS_ENUM.optional(),
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict();

export type RescheduleDeliveryInput = z.input<
  typeof rescheduleDeliveryInputSchema
>;

export interface RescheduleDeliveryResult {
  order: OrderDto;
  previousSlotStart: string | null;
  previousSlotEnd: string | null;
  newSlotStart: string;
  newSlotEnd: string;
}

export const listStaffDeliveryOrdersInputSchema = z.object({
  unitId: z.uuid("Unidade inválida.").optional(),
  dateFrom: z
    .string()
    .trim()
    .regex(DATE_YMD_REGEX, "Data inicial inválida.")
    .optional(),
  dateTo: z
    .string()
    .trim()
    .regex(DATE_YMD_REGEX, "Data final inválida.")
    .optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export type ListStaffDeliveryOrdersInput = z.input<
  typeof listStaffDeliveryOrdersInputSchema
>;

export interface StaffDeliveryOrderListItemDto {
  id: string;
  number: string;
  unitId: string;
  unitShortName: string;
  status: OrderStatus;
  statusLabel: string;
  deliverySlotStart: string | null;
  deliverySlotEnd: string | null;
  neighborhood: string | null;
  deliveryDistanceM: number | null;
  shippingCents: number;
  deliveryApprox: boolean;
  revision: number;
  itemCount: number;
  deliveryAttemptsCount: number;
  dispatchNote: string | null;
  allowedActions: Pick<
    StaffOrderAllowedActionsDto,
    | "canStartPreparing"
    | "canMarkOutForDelivery"
    | "canRecordDeliveryAttemptFailed"
    | "canComplete"
    | "canRescheduleDelivery"
  >;
}

export interface StaffDeliveryOrdersListDto {
  items: StaffDeliveryOrderListItemDto[];
  truncated: boolean;
  limit: number;
}

/**
 * Minimal courier delivery sheet DTO for `/admin/pedidos/[number]/entrega` (F3d-04 AC-5).
 * Strictly excludes customer e-mail, product names, unit prices, and order total.
 */
export interface StaffDeliverySheetDto {
  orderId: string;
  number: string;
  unitId: string;
  unitName: string;
  status: OrderStatus;
  statusLabel: string;
  paidOnline: boolean;
  contactName: string;
  contactPhone: string;
  whatsappUrl: string | null;
  googleMapsUrl: string | null;
  addressLine1: string;
  addressLine2: string;
  addressReference: string | null;
  deliverySlotStart: string | null;
  deliverySlotEnd: string | null;
  customerNote: string | null;
  dispatchNote: string | null;
  deliveryAttemptNotes: Array<{
    attemptNumber: number;
    note: string;
    createdAt: string;
  }>;
  totalUnits: number;
  itemLinesCount: number;
}

export {
  buildDeliveryWhatsAppLink,
  buildGoogleMapsSearchUrl,
  DELIVERY_NOTE_MAX_LENGTH,
  DELIVERY_PANEL_QUEUE_STATUSES,
  formatDistancePt,
  formatFullDeliveryAddress,
  isReschedulableDeliveryStatus,
  optionalDeliveryNoteSchema,
  requiredDeliveryAttemptNoteSchema,
  RESCHEDULABLE_DELIVERY_STATUSES,
  type FormattedFullDeliveryAddress,
} from "./delivery-ops";
