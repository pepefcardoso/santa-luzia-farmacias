import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { cookies as nextCookies } from "next/headers";
import { ORDER_ACCESS_COOKIE_NAME } from "@/lib/auth-constants";
import {
  businessMinutesBetween,
  isOpenAt,
  nextOpening,
  saoPauloLocalToUtcMs,
} from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, isOk, ok, type Result } from "@/lib/result";
import {
  getOrderAccessCookieSecret,
  readOrderAccessCookie,
} from "@/lib/signed-cookie";
import { systemClock, type Clock } from "@/lib/time";
import { getPublicProductsForCart } from "@/modules/catalog/queries";
import {
  isDeliveryOptionAvailable,
  maskDeliveryAddress,
} from "@/modules/fulfillment/dto";
import type { CustomerActor, CustomerAddressDto } from "@/modules/identity/dto";
import {
  ANON_ACTOR,
  authorize,
  getCustomerActor,
  getCustomerProfile,
  getStaffDisplayNames,
  listCustomerAddresses,
  type AnonActor,
} from "@/modules/identity/queries";
import type { AvailabilityStatus } from "@/modules/inventory/dto";
import {
  getCartAvailabilityMap,
  hasActiveReservation,
} from "@/modules/inventory/queries";
import {
  isOnlineCardAvailable,
  isOnlinePixAvailable,
} from "@/modules/payments/queries";
import {
  getSetting,
  getUnitHours,
  getUnitProfile,
  listUnitClosures,
  listUnitProfiles,
} from "@/modules/settings/queries";
import {
  ADMIN_ORDER_TABS,
  ADMIN_TAB_STATUSES,
  buildDeliveryWhatsAppLink,
  buildGoogleMapsSearchUrl,
  computeOrderSlaStatus,
  DELIVERY_PANEL_QUEUE_STATUSES,
  extractCustomerFirstName,
  FISCAL_PENDING_ELIGIBLE_STATUSES,
  formatFullDeliveryAddress,
  listOrdersInputSchema,
  listStaffDeliveryOrdersInputSchema,
  listStaffOrdersInputSchema,
  ORDER_REASON_CODES,
  PUBLIC_ORDER_ID_REGEX,
  quoteCartInputSchema,
  toWhatsAppNumber,
  type AdminOrderUnitCounterDto,
  type CartQuoteDto,
  type CartQuoteLineDto,
  type CartQuoteWarningDto,
  type CartUnitSlug,
  type CheckoutPageDataDto,
  type CheckoutPageUnitDto,
  type ListOrdersInput,
  type ListStaffOrdersInput,
  type OrderAccessScope,
  type OrderDetailDto,
  type OrderEmailContextDto,
  type OrderError,
  type OrderListGroup,
  type OrderReasonCode,
  type OrderStatus,
  type OrderSummaryDto,
  type OrderViewer,
  type PayPageOrderDto,
  type PublicOrderDto,
  type QuoteCartInput,
  type StaffDeliveryOrderListItemDto,
  type StaffDeliveryOrdersListDto,
  type StaffDeliverySheetDto,
  type StaffOrderDetailDto,
  type ListStaffDeliveryOrdersInput,
  type StaffOrderListItemDto,
  type StaffOrderListPageDto,
  type StaffOrderRevisionItemDiffDto,
  type StaffOrderTabCountsDto,
} from "./dto";
import {
  ORDER_REASON_LABELS_PT,
  ORDER_STATUS_LABELS_PT,
} from "./notifications";
import {
  authorizeStaffOrderAction,
  computeAllowedStaffOrderActions,
  type OrderActor,
} from "./policies";
import {
  order,
  orderItem,
  orderRevision,
  orderStatusHistory,
} from "./schema";
import { isTerminalStatus } from "./state-machine";

const GROUP_TO_STATUSES: Record<OrderListGroup, readonly OrderStatus[] | null> =
  {
    pending: ["PENDING_CONFIRMATION"],
    active: ["AWAITING_PAYMENT", "CONFIRMED_PAY_AT_STORE", "PAID", "PREPARING"],
    ready: ["READY", "OUT_FOR_DELIVERY"],
    completed: ["COMPLETED"],
    cancelled: ["REJECTED", "EXPIRED", "CANCELLED", "REFUNDED"],
    all: null,
  };

/**
 * Lists orders for authorized staff, scoped by `unitId` (F3a-01 AC-10, AC-21).
 * Cross-unit staff receive `NotFound`.
 */
export async function listOrders(
  actor: OrderActor,
  rawInput?: ListOrdersInput,
  deps?: { db?: DbExecutor },
): Promise<
  Result<{ items: OrderSummaryDto[]; nextCursor: string | null }, OrderError>
> {
  if (actor.realm !== "staff") {
    return err({
      code: "Forbidden",
      message: "Acesso restrito à equipe.",
    });
  }

  const parsed = listOrdersInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Filtros inválidos.",
    });
  }

  const input = parsed.data;

  // Enforce unit scope: non-admin querying another unit gets NotFound (AC-21)
  if (input.unitId) {
    if (!actor.isAdmin && !actor.unitIds.includes(input.unitId)) {
      return err({ code: "NotFound", message: "Unidade não encontrada." });
    }
    const authz = authorize(actor, "order.view_unit", {
      unitId: input.unitId,
    });
    if (isErr(authz)) {
      return err({ code: "Forbidden", message: authz.error.message });
    }
  } else if (!actor.isAdmin) {
    if (actor.unitIds.length === 0) {
      return ok({ items: [], nextCursor: null });
    }
    const authz = authorize(actor, "order.view_unit", {
      unitId: actor.unitIds[0],
    });
    if (isErr(authz)) {
      return err({ code: "Forbidden", message: authz.error.message });
    }
  }

  const conditions: SQL[] = [];
  if (input.unitId) {
    conditions.push(eq(order.unitId, input.unitId));
  } else if (!actor.isAdmin) {
    conditions.push(inArray(order.unitId, [...actor.unitIds]));
  }

  const statuses = GROUP_TO_STATUSES[input.group];
  if (statuses) {
    conditions.push(inArray(order.status, [...statuses]));
  }

  if (input.cursor) {
    const cursorDate = new Date(input.cursor);
    if (!Number.isNaN(cursorDate.getTime())) {
      conditions.push(lt(order.createdAt, cursorDate));
    }
  }

  if (input.query && input.query.length > 0) {
    const pattern = `%${input.query.replace(/[%_]/g, "\\$&")}%`;
    conditions.push(
      or(
        ilike(order.number, pattern),
        ilike(order.contactName, pattern),
        ilike(order.contactEmail, pattern),
      )!,
    );
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select({
      id: order.id,
      number: order.number,
      unitId: order.unitId,
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      paymentMode: order.paymentMode,
      totalCents: order.totalCents,
      revision: order.revision,
      createdAt: order.createdAt,
      expiresAt: order.expiresAt,
    })
    .from(order)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(order.createdAt))
    .limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
  const nextCursor = hasMore
    ? pageRows[pageRows.length - 1]!.createdAt.toISOString()
    : null;

  return ok({
    items: pageRows.map((r) => ({
      id: r.id,
      number: r.number,
      unitId: r.unitId,
      status: r.status,
      fulfillmentType: r.fulfillmentType,
      paymentMode: r.paymentMode,
      totalCents: r.totalCents,
      revision: r.revision,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    })),
    nextCursor,
  });
}

/**
 * Loads full order detail by `number` (`SL-000123`) for authorized staff ONLY (F3a-01).
 * NEVER call this from public/storefront routes — `number` is not a public credential.
 * Cross-unit staff receive `NotFound` (AC-21).
 */
export async function getOrderDetail(
  actor: OrderActor,
  orderNumber: string,
  deps?: { db?: DbExecutor },
): Promise<Result<OrderDetailDto, OrderError>> {
  const normalizedNumber = orderNumber.trim().toUpperCase();
  if (!/^SL-\d{6,}$/.test(normalizedNumber)) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select()
    .from(order)
    .where(eq(order.number, normalizedNumber))
    .limit(1);

  if (!row) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const authz = authorizeStaffOrderAction(actor, "order.view_unit", row.unitId);
  if (isErr(authz)) {
    return authz;
  }

  const [items, history, revisions] = await Promise.all([
    db
      .select()
      .from(orderItem)
      .where(eq(orderItem.orderId, row.id))
      .orderBy(asc(orderItem.productId)),
    db
      .select()
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, row.id))
      .orderBy(asc(orderStatusHistory.createdAt)),
    db
      .select()
      .from(orderRevision)
      .where(eq(orderRevision.orderId, row.id))
      .orderBy(asc(orderRevision.revisionNo)),
  ]);

  return ok({
    id: row.id,
    number: row.number,
    publicId: row.publicId,
    unitId: row.unitId,
    customerId: row.customerId,
    contactName: row.contactName,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    fulfillmentType: row.fulfillmentType,
    paymentMode: row.paymentMode,
    status: row.status,
    fiscalStatus: row.fiscalStatus,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    shippingCents: row.shippingCents,
    totalCents: row.totalCents,
    refundedCents: row.refundedCents,
    storePaymentMethod: row.storePaymentMethod,
    storePaymentAmountCents: row.storePaymentAmountCents,
    storePaymentRecordedAt: row.storePaymentRecordedAt
      ? row.storePaymentRecordedAt.toISOString()
      : null,
    customerNote: row.customerNote,
    deliveryAddress: row.deliveryAddress ?? null,
    deliveryDistanceM: row.deliveryDistanceM,
    deliverySlotStart: row.deliverySlotStart
      ? row.deliverySlotStart.toISOString()
      : null,
    deliverySlotEnd: row.deliverySlotEnd
      ? row.deliverySlotEnd.toISOString()
      : null,
    deliveryApprox: row.deliveryApprox,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    cancelReason: row.cancelReason,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    items: items.map((i) => ({
      id: i.id,
      productId: i.productId,
      nameSnapshot: i.nameSnapshot,
      eanSnapshot: i.eanSnapshot,
      trierCodeSnapshot: i.trierCodeSnapshot,
      unitPriceCents: i.unitPriceCents,
      originalQuantity: i.originalQuantity,
      quantity: i.quantity,
      lineTotalCents: i.lineTotalCents,
      unavailableReason: i.unavailableReason,
    })),
    history: history.map((h) => ({
      id: h.id,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actorType: h.actorType,
      actorId: h.actorId,
      note: h.note,
      createdAt: h.createdAt.toISOString(),
    })),
    revisions: revisions.map((rv) => ({
      id: rv.id,
      revisionNo: rv.revisionNo,
      actorId: rv.actorId,
      reason: rv.reason,
      totalBeforeCents: rv.totalBeforeCents,
      totalAfterCents: rv.totalAfterCents,
      createdAt: rv.createdAt.toISOString(),
    })),
  });
}

function isReasonCode(value: string | null): value is OrderReasonCode {
  return (
    value !== null &&
    (ORDER_REASON_CODES as readonly string[]).includes(value)
  );
}

/**
 * Resolves an `OrderViewer` for a given `publicId` by combining:
 * 1. Authenticated customer owner (`customer_id === actor.id`), and
 * 2. Signed `sl_oa` cookie list (verifying HMAC + expiry).
 *
 * Even with a valid `pay` scope in cookie, `pay` is ONLY granted when the order in DB
 * is `AWAITING_PAYMENT` with `expires_at > now` (F3a-02 AC-12).
 */
export async function getOrderViewer(
  publicId: string,
  deps?: {
    db?: DbExecutor;
    clock?: Clock;
    rawCookie?: string | null;
    cookieSecret?: string;
    customerId?: string | null;
  },
): Promise<OrderViewer | null> {
  if (!PUBLIC_ORDER_ID_REGEX.test(publicId)) {
    return null;
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [row] = await db
    .select({
      id: order.id,
      publicId: order.publicId,
      customerId: order.customerId,
      status: order.status,
      expiresAt: order.expiresAt,
    })
    .from(order)
    .where(eq(order.publicId, publicId))
    .limit(1);

  if (!row) {
    return null;
  }

  const canPayInDb =
    row.status === "AWAITING_PAYMENT" &&
    row.expiresAt !== null &&
    row.expiresAt > now;

  // 1. Check authenticated customer ownership
  let customerId = deps?.customerId;
  if (customerId === undefined) {
    const customer = await getCustomerActor();
    customerId = customer?.id ?? null;
  }
  if (customerId && row.customerId === customerId) {
    const scopes: OrderAccessScope[] = canPayInDb ? ["view", "pay"] : ["view"];
    return {
      orderId: row.id,
      publicId: row.publicId,
      scopes,
      via: "customer",
    };
  }

  // 2. Check signed `sl_oa` cookie
  let rawCookie = deps?.rawCookie;
  if (rawCookie === undefined) {
    try {
      rawCookie =
        (await nextCookies()).get(ORDER_ACCESS_COOKIE_NAME)?.value ?? null;
    } catch {
      rawCookie = null;
    }
  }
  if (!rawCookie) {
    return null;
  }

  let secret = deps?.cookieSecret;
  if (!secret) {
    try {
      secret = getOrderAccessCookieSecret();
    } catch {
      return null;
    }
  }

  const entries = readOrderAccessCookie(rawCookie, secret, now);
  const match = entries.find((entry) => entry.p === publicId);
  if (!match) {
    return null;
  }

  const scopes: OrderAccessScope[] =
    match.s === "pv" && canPayInDb ? ["view", "pay"] : ["view"];

  return {
    orderId: row.id,
    publicId: row.publicId,
    scopes,
    via: "token",
  };
}

/**
 * Loads the strictly sanitized public tracking DTO for `/pedido/[publicId]` (F3a-02 AC-5).
 * NEVER returns `trier_*`, `customerNote`, internal notes, `idempotencyKey`, or `requestHash`.
 */
export async function getPublicOrderByViewer(
  publicId: string,
  viewer: OrderViewer,
  deps?: { db?: DbExecutor },
): Promise<Result<PublicOrderDto, OrderError>> {
  if (
    !PUBLIC_ORDER_ID_REGEX.test(publicId) ||
    viewer.publicId !== publicId ||
    !viewer.scopes.includes("view")
  ) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      id: order.id,
      publicId: order.publicId,
      number: order.number,
      unitId: order.unitId,
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      paymentMode: order.paymentMode,
      subtotalCents: order.subtotalCents,
      discountCents: order.discountCents,
      shippingCents: order.shippingCents,
      totalCents: order.totalCents,
      deliveryAddress: order.deliveryAddress,
      deliverySlotStart: order.deliverySlotStart,
      deliverySlotEnd: order.deliverySlotEnd,
      expiresAt: order.expiresAt,
      createdAt: order.createdAt,
    })
    .from(order)
    .where(and(eq(order.id, viewer.orderId), eq(order.publicId, publicId)))
    .limit(1);

  if (!row) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const [items, history, unitProfile, pickupHoldHours] = await Promise.all([
    db
      .select({
        id: orderItem.id,
        nameSnapshot: orderItem.nameSnapshot,
        unitPriceCents: orderItem.unitPriceCents,
        originalQuantity: orderItem.originalQuantity,
        quantity: orderItem.quantity,
        lineTotalCents: orderItem.lineTotalCents,
        unavailableReason: orderItem.unavailableReason,
      })
      .from(orderItem)
      .where(eq(orderItem.orderId, row.id))
      .orderBy(asc(orderItem.productId)),
    db
      .select({
        fromStatus: orderStatusHistory.fromStatus,
        toStatus: orderStatusHistory.toStatus,
        createdAt: orderStatusHistory.createdAt,
      })
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, row.id))
      .orderBy(asc(orderStatusHistory.createdAt)),
    getUnitProfile(row.unitId, { db }),
    getSetting("orders.pickupHoldHours", { unitId: row.unitId, fresh: true, db }),
  ]);

  return ok({
    publicId: row.publicId,
    number: row.number,
    status: row.status,
    statusLabel: ORDER_STATUS_LABELS_PT[row.status],
    isTerminal: isTerminalStatus(row.status),
    canCancel: row.status === "PENDING_CONFIRMATION",
    fulfillmentType: row.fulfillmentType,
    paymentMode: row.paymentMode,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    shippingCents: row.shippingCents,
    totalCents: row.totalCents,
    deliveryAddressMasked:
      row.fulfillmentType === "delivery"
        ? maskDeliveryAddress(row.deliveryAddress)
        : null,
    deliverySlotStart: row.deliverySlotStart
      ? row.deliverySlotStart.toISOString()
      : null,
    deliverySlotEnd: row.deliverySlotEnd
      ? row.deliverySlotEnd.toISOString()
      : null,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    pickupHoldHours,
    createdAt: row.createdAt.toISOString(),
    unit: {
      name: unitProfile?.name ?? "Santa Luzia Farmácias",
      addressLine: unitProfile?.addressLine ?? "",
      neighborhood: unitProfile?.neighborhood ?? "",
      city: unitProfile?.city ?? "Tubarão",
      state: unitProfile?.state ?? "SC",
      phone: unitProfile?.phone ?? "",
      whatsapp: unitProfile?.whatsapp ?? "",
    },
    items: items.map((i) => ({
      id: i.id,
      nameSnapshot: i.nameSnapshot,
      unitPriceCents: i.unitPriceCents,
      originalQuantity: i.originalQuantity,
      quantity: i.quantity,
      lineTotalCents: i.lineTotalCents,
      unavailableReasonLabel: isReasonCode(i.unavailableReason)
        ? ORDER_REASON_LABELS_PT[i.unavailableReason]
        : null,
    })),
    timeline: history
      .filter((h) => h.fromStatus === null || h.fromStatus !== h.toStatus)
      .map((h) => ({
        status: h.toStatus,
        label: ORDER_STATUS_LABELS_PT[h.toStatus],
        createdAt: h.createdAt.toISOString(),
      })),
  });
}

/**
 * Loads order context for the `notifications.send_email` job handler (system actor ONLY, F3a-02).
 * Returns ONLY standardized reason codes (never free-text notes) and zero product names.
 */
export async function loadOrderEmailContext(
  orderId: string,
  deps?: { db?: DbExecutor },
): Promise<OrderEmailContextDto | null> {
  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      id: order.id,
      number: order.number,
      publicId: order.publicId,
      unitId: order.unitId,
      contactName: order.contactName,
      contactEmail: order.contactEmail,
      fulfillmentType: order.fulfillmentType,
      status: order.status,
      shippingCents: order.shippingCents,
      totalCents: order.totalCents,
      deliveryAddress: order.deliveryAddress,
      deliverySlotStart: order.deliverySlotStart,
      deliverySlotEnd: order.deliverySlotEnd,
      expiresAt: order.expiresAt,
      cancelReason: order.cancelReason,
      revision: order.revision,
    })
    .from(order)
    .where(eq(order.id, orderId))
    .limit(1);

  if (!row) {
    return null;
  }

  const [unitProfile, pickupHoldHours] = await Promise.all([
    getUnitProfile(row.unitId, { db }),
    getSetting("orders.pickupHoldHours", { unitId: row.unitId, fresh: true, db }),
  ]);

  return {
    orderId: row.id,
    number: row.number,
    publicId: row.publicId,
    unitId: row.unitId,
    unitName: unitProfile?.name ?? "Santa Luzia Farmácias",
    unitPhone: unitProfile?.phone ?? "",
    unitWhatsapp: unitProfile?.whatsapp ?? "",
    contactName: row.contactName,
    contactEmail: row.contactEmail,
    fulfillmentType: row.fulfillmentType,
    status: row.status,
    shippingCents: row.shippingCents,
    totalCents: row.totalCents,
    deliveryAddressMasked:
      row.fulfillmentType === "delivery"
        ? maskDeliveryAddress(row.deliveryAddress)
        : null,
    deliverySlotStart: row.deliverySlotStart
      ? row.deliverySlotStart.toISOString()
      : null,
    deliverySlotEnd: row.deliverySlotEnd
      ? row.deliverySlotEnd.toISOString()
      : null,
    pickupHoldHours,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    reasonCode: isReasonCode(row.cancelReason) ? row.cancelReason : null,
    revision: row.revision,
  };
}

const CART_AVAILABILITY_LABELS_PT: Record<AvailabilityStatus, string> = {
  available: "Disponível",
  low: "Últimas unidades",
  out: "Indisponível",
};

/**
 * Resolves the actor for guest or authenticated customer checkout (F3a-03).
 * Follows the same pattern as `getOrderViewer`: returns `CustomerActor` when a verified
 * customer session exists, otherwise `ANON_ACTOR`. Server Actions in `app/` call this
 * helper instead of reading the session directly.
 */
export async function resolveCheckoutActor(deps?: {
  headers?: Headers;
  db?: DbExecutor;
}): Promise<CustomerActor | AnonActor> {
  const customer = await getCustomerActor(deps);
  return customer ?? ANON_ACTOR;
}

/**
 * Server-side cart quotation (F3a-03, ADR-011):
 * Always computes prices, promotions, availability, `maxQty = min(available, max_per_cart)`,
 * warnings, totals, unit status, and `nextOpening` from authoritative DB state.
 * Every blocking setting is read with `{ fresh: true }`.
 */
export async function quoteCart(
  rawInput: QuoteCartInput,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<CartQuoteDto, OrderError>> {
  const parsed = quoteCartInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados do carrinho inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const profiles = await listUnitProfiles({ db });
  const unitProfile = profiles.find(
    (p) => p.active && p.slug === input.unitSlug,
  );
  if (!unitProfile) {
    return err({
      code: "NotFound",
      message: "Unidade não encontrada.",
    });
  }

  const [
    storeEnabled,
    checkoutEnabled,
    temporarilyClosed,
    minAmountCents,
    maxItemsPerOrder,
    hours,
    closures,
  ] = await Promise.all([
    getSetting("store.enabled", { fresh: true, db }),
    getSetting("checkout.enabled", {
      unitId: unitProfile.unitId,
      fresh: true,
      db,
    }),
    getSetting("unit.temporarilyClosed", {
      unitId: unitProfile.unitId,
      fresh: true,
      db,
    }),
    getSetting("orders.minAmountCents", {
      unitId: unitProfile.unitId,
      fresh: true,
      db,
    }),
    getSetting("orders.maxItemsPerOrder", { fresh: true, db }),
    getUnitHours(unitProfile.unitId, { db }),
    listUnitClosures({ unitId: unitProfile.unitId, includeGlobal: true, db }),
  ]);

  const isOpenNow =
    !temporarilyClosed && isOpenAt(hours, closures, now);
  const nextOpeningDate = isOpenNow
    ? null
    : nextOpening(hours, closures, now);

  // Merge duplicate productIds while preserving first-seen order
  const mergedItems = new Map<
    string,
    { qty: number; knownUnitPriceCents?: number }
  >();
  for (const item of input.items) {
    const prev = mergedItems.get(item.productId);
    mergedItems.set(item.productId, {
      qty: Math.min((prev?.qty ?? 0) + item.qty, 999),
      knownUnitPriceCents:
        item.knownUnitPriceCents ?? prev?.knownUnitPriceCents,
    });
  }

  const requestedIds = Array.from(mergedItems.keys());
  const productsMap = await getPublicProductsForCart(requestedIds, {
    db,
    clock,
  });

  const visibleItemsForStock = Array.from(productsMap.values()).map((p) => ({
    productId: p.id,
    maxPerCart: p.maxPerCart,
  }));
  const availabilityMap = await getCartAvailabilityMap(
    unitProfile.unitId,
    visibleItemsForStock,
    { db, clock },
  );

  const lines: CartQuoteLineDto[] = [];
  const warnings: CartQuoteWarningDto[] = [];

  if (!storeEnabled) {
    warnings.push({
      code: "STORE_DISABLED",
      message: "A loja online está temporariamente indisponível.",
      blocking: true,
    });
  } else if (temporarilyClosed) {
    warnings.push({
      code: "UNIT_TEMPORARILY_CLOSED",
      message:
        "Esta unidade está fechada temporariamente e não está recebendo pedidos no momento.",
      blocking: true,
    });
  } else if (!checkoutEnabled) {
    warnings.push({
      code: "CHECKOUT_DISABLED",
      message:
        "Os pedidos online estão temporariamente desativados nesta unidade.",
      blocking: true,
    });
  }

  let subtotalCents = 0;

  for (const productId of requestedIds) {
    const req = mergedItems.get(productId)!;
    const prod = productsMap.get(productId);

    if (!prod) {
      warnings.push({
        code: "PRODUCT_REMOVED",
        productId,
        message:
          "Um produto do seu carrinho não está mais disponível no catálogo e precisa ser removido.",
        blocking: true,
      });
      continue;
    }

    const avail = availabilityMap[productId] ?? {
      status: "out" as AvailabilityStatus,
      maxQty: 0,
    };
    const priceChanged =
      req.knownUnitPriceCents !== undefined &&
      req.knownUnitPriceCents !== prod.effectivePriceCents;

    if (priceChanged) {
      warnings.push({
        code: "PRICE_CHANGED",
        productId,
        message: `O preço de "${prod.name}" foi atualizado.`,
        blocking: false,
      });
    }

    if (avail.status === "out" || avail.maxQty <= 0) {
      warnings.push({
        code: "OUT_OF_STOCK",
        productId,
        message: `"${prod.name}" está indisponível nesta unidade.`,
        blocking: true,
      });
    } else if (req.qty > avail.maxQty) {
      warnings.push({
        code: "MAX_QTY_EXCEEDED",
        productId,
        message: `A quantidade máxima disponível para "${prod.name}" nesta unidade é ${avail.maxQty}.`,
        blocking: true,
      });
    }

    const effectiveQty = avail.maxQty > 0 ? Math.min(req.qty, avail.maxQty) : 0;
    const lineTotalCents = prod.effectivePriceCents * effectiveQty;
    subtotalCents += lineTotalCents;

    lines.push({
      productId: prod.id,
      slug: prod.slug,
      name: prod.name,
      primaryImage: prod.primaryImage,
      priceCents: prod.priceCents,
      effectivePriceCents: prod.effectivePriceCents,
      hasActivePromo: prod.hasActivePromo,
      requestedQty: req.qty,
      maxQty: avail.maxQty,
      availability: avail.status,
      availabilityLabel: CART_AVAILABILITY_LABELS_PT[avail.status],
      lineTotalCents,
      priceChanged,
    });
  }

  const distinctItemCount = lines.length;
  if (distinctItemCount > maxItemsPerOrder) {
    warnings.push({
      code: "MAX_ITEMS_EXCEEDED",
      message: `O limite máximo é de ${maxItemsPerOrder} itens distintos por pedido.`,
      blocking: true,
    });
  }

  const totalCents = subtotalCents;
  if (lines.length > 0 && totalCents < minAmountCents) {
    warnings.push({
      code: "MIN_AMOUNT_NOT_MET",
      message: "O valor total do pedido está abaixo do mínimo para esta unidade.",
      blocking: true,
    });
  }

  const hasBlockingWarning = warnings.some((w) => w.blocking);
  const canCheckout =
    storeEnabled &&
    checkoutEnabled &&
    !temporarilyClosed &&
    lines.length > 0 &&
    !hasBlockingWarning;

  return ok({
    unit: {
      unitId: unitProfile.unitId,
      unitSlug: unitProfile.slug as CartUnitSlug,
      unitName: unitProfile.name,
      unitShortName: unitProfile.shortName,
      addressLine: unitProfile.addressLine,
      neighborhood: unitProfile.neighborhood,
      city: unitProfile.city,
      state: unitProfile.state,
      phone: unitProfile.phone,
      whatsapp: unitProfile.whatsapp,
      storeEnabled,
      checkoutEnabled,
      temporarilyClosed,
      isOpenNow,
      nextOpening: nextOpeningDate ? nextOpeningDate.toISOString() : null,
    },
    lines,
    warnings,
    subtotalCents,
    totalCents,
    minAmountCents,
    maxItemsPerOrder,
    distinctItemCount,
    canCheckout,
  });
}

/**
 * Loads initial server-side data for `/checkout` (F3a-03):
 * active units with checkout status/hours/`nextOpening`, legal versions, and logged-in prefill.
 */
export async function getCheckoutPageData(deps?: {
  db?: DbExecutor;
  clock?: Clock;
  headers?: Headers;
}): Promise<CheckoutPageDataDto> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [
    storeEnabled,
    onlinePixEnabled,
    onlineCardEnabled,
    termsVersion,
    privacyVersion,
    cpfRetentionDays,
    profiles,
    customer,
  ] = await Promise.all([
    getSetting("store.enabled", { fresh: true, db }),
    isOnlinePixAvailable({ db, clock: deps?.clock }),
    isOnlineCardAvailable({ db, clock: deps?.clock }),
    getSetting("legal.termsVersion", { fresh: true, db }),
    getSetting("legal.privacyVersion", { fresh: true, db }),
    getSetting("privacy.cpfRetentionDays", { fresh: true, db }),
    listUnitProfiles({ db }),
    getCustomerActor({ db, headers: deps?.headers }),
  ]);

  const onlinePaymentEnabled = onlinePixEnabled || onlineCardEnabled;

  let prefill: CheckoutPageDataDto["prefill"] = null;
  let savedAddresses: CustomerAddressDto[] = [];
  if (customer) {
    const [profileRes, addressesRes] = await Promise.all([
      getCustomerProfile(customer, customer.id, {
        db: deps?.db as Parameters<typeof getCustomerProfile>[2] extends
          | { db?: infer D }
          | undefined
          ? D
          : never,
      }),
      listCustomerAddresses(customer, customer.id, { db }),
    ]);
    if (!isErr(profileRes)) {
      prefill = {
        name: profileRes.value.name,
        email: profileRes.value.email,
        phone: profileRes.value.phone ?? "",
      };
    } else {
      prefill = {
        name: customer.name,
        email: customer.email,
        phone: "",
      };
    }
    if (!isErr(addressesRes)) {
      savedAddresses = addressesRes.value;
    }
  }

  const activeProfiles = profiles.filter(
    (p) => p.active && (p.slug === "km60" || p.slug === "morrotes"),
  );

  const units: CheckoutPageUnitDto[] = await Promise.all(
    activeProfiles.map(async (p) => {
      const [
        checkoutEnabled,
        temporarilyClosed,
        minAmountCents,
        unitDeliveryEnabled,
        hours,
        closures,
      ] = await Promise.all([
        getSetting("checkout.enabled", { unitId: p.unitId, fresh: true, db }),
        getSetting("unit.temporarilyClosed", {
          unitId: p.unitId,
          fresh: true,
          db,
        }),
        getSetting("orders.minAmountCents", {
          unitId: p.unitId,
          fresh: true,
          db,
        }),
        getSetting("delivery.enabled", { unitId: p.unitId, fresh: true, db }),
        getUnitHours(p.unitId, { db }),
        listUnitClosures({ unitId: p.unitId, includeGlobal: true, db }),
      ]);

      const isOpenNow = !temporarilyClosed && isOpenAt(hours, closures, now);
      const nextOpen = isOpenNow ? null : nextOpening(hours, closures, now);
      const hasUnitCoordinates =
        p.lat !== null &&
        p.lng !== null &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lng);

      return {
        id: p.unitId,
        slug: p.slug as CartUnitSlug,
        name: p.name,
        shortName: p.shortName,
        addressLine: p.addressLine,
        neighborhood: p.neighborhood,
        city: p.city,
        state: p.state,
        phone: p.phone,
        whatsapp: p.whatsapp,
        checkoutEnabled,
        temporarilyClosed,
        isOpenNow,
        nextOpening: nextOpen ? nextOpen.toISOString() : null,
        minAmountCents,
        deliveryEnabled: isDeliveryOptionAvailable({
          deliveryEnabled: unitDeliveryEnabled,
          hasUnitCoordinates,
          onlinePaymentAvailable: onlinePaymentEnabled,
        }),
      };
    }),
  );

  return {
    storeEnabled,
    onlinePixEnabled,
    onlinePaymentEnabled,
    units,
    prefill,
    savedAddresses,
    legalVersions: {
      termsVersion,
      privacyVersion,
    },
    cpfRetentionDays,
  };
}

// ---------------------------------------------------------------------------
// Staff Order Panel Queries (F3a-04)
// ---------------------------------------------------------------------------

const COMPLETED_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1_000;

interface UnitSlaContext {
  unitName: string;
  unitShortName: string;
  hours: Awaited<ReturnType<typeof getUnitHours>>;
  closures: Awaited<ReturnType<typeof listUnitClosures>>;
  slaMinutes: number;
}

async function loadUnitSlaContextMap(
  unitIds: readonly string[],
  db: DbExecutor,
): Promise<Map<string, UnitSlaContext>> {
  const uniqueIds = Array.from(new Set(unitIds));
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const unitRows = await db
    .select({ id: unit.id, name: unit.name, shortName: unit.shortName })
    .from(unit)
    .where(inArray(unit.id, uniqueIds));
  const unitById = new Map(unitRows.map((u) => [u.id, u]));

  const entries = await Promise.all(
    uniqueIds.map(async (uid) => {
      const [hours, closures, slaMinutes] = await Promise.all([
        getUnitHours(uid, { db }),
        listUnitClosures({ unitId: uid, includeGlobal: true, db }),
        getSetting("orders.confirmSlaMinutes", {
          unitId: uid,
          fresh: true,
          db,
        }),
      ]);
      const u = unitById.get(uid);
      return [
        uid,
        {
          unitName: u?.name ?? "Unidade",
          unitShortName: u?.shortName ?? "Unidade",
          hours,
          closures,
          slaMinutes,
        },
      ] as const;
    }),
  );

  return new Map(entries);
}

/**
 * Lists orders for the staff panel (`/admin/pedidos`) with tab counts, business-minutes SLA,
 * and strict PII minimization (NEVER returns phone, email, or full name in list DTO, F3a-04 AC-10).
 * Cross-unit requests return `NotFound` (AC-2).
 */
export async function listStaffOrders(
  actor: OrderActor,
  rawInput?: ListStaffOrdersInput,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<StaffOrderListPageDto, OrderError>> {
  if (actor.realm !== "staff") {
    return err({
      code: "Forbidden",
      message: "Acesso restrito à equipe.",
    });
  }

  const parsed = listStaffOrdersInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Filtros inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  // Enforce unit scope: unauthorized unitId returns NotFound (AC-2)
  if (input.unitId) {
    if (!actor.isAdmin && !actor.unitIds.includes(input.unitId)) {
      return err({ code: "NotFound", message: "Unidade não encontrada." });
    }
    const authz = authorize(actor, "order.view_unit", {
      unitId: input.unitId,
    });
    if (isErr(authz)) {
      return err({ code: "Forbidden", message: authz.error.message });
    }
  } else if (!actor.isAdmin) {
    if (actor.unitIds.length === 0) {
      return ok({
        items: [],
        nextCursor: null,
        counts: {
          pending: 0,
          awaiting_payment: 0,
          preparing: 0,
          ready: 0,
          completed: 0,
          cancelled: 0,
        },
        fiscalPendingCount: 0,
      });
    }
    const authz = authorize(actor, "order.view_unit", {
      unitId: actor.unitIds[0],
    });
    if (isErr(authz)) {
      return err({ code: "Forbidden", message: authz.error.message });
    }
  }

  const unitScopeConditions: SQL[] = [];
  if (input.unitId) {
    unitScopeConditions.push(eq(order.unitId, input.unitId));
  } else if (!actor.isAdmin) {
    unitScopeConditions.push(inArray(order.unitId, [...actor.unitIds]));
  }

  const sevenDaysAgo = new Date(now.getTime() - COMPLETED_LOOKBACK_MS);

  // Tab counters scoped to unit (completed counts last 7 days) + fiscal pending count (F3a-05)
  const [countRows, [fiscalPendingRow]] = await Promise.all([
    db
      .select({
        status: order.status,
        cnt: sql<number>`count(*)::int`,
        recentCompletedCnt: sql<number>`count(*) FILTER (WHERE ${order.status} = 'COMPLETED' AND coalesce(${order.completedAt}, ${order.createdAt}) >= ${sevenDaysAgo})::int`,
      })
      .from(order)
      .where(
        unitScopeConditions.length > 0 ? and(...unitScopeConditions) : undefined,
      )
      .groupBy(order.status),
    db
      .select({
        cnt: sql<number>`count(*)::int`,
      })
      .from(order)
      .where(
        and(
          ...unitScopeConditions,
          inArray(order.status, [...FISCAL_PENDING_ELIGIBLE_STATUSES]),
          eq(order.fiscalStatus, "not_entered"),
        ),
      ),
  ]);

  const fiscalPendingCount = Number(fiscalPendingRow?.cnt ?? 0);

  const counts: StaffOrderTabCountsDto = {
    pending: 0,
    awaiting_payment: 0,
    preparing: 0,
    ready: 0,
    completed: 0,
    cancelled: 0,
  };

  for (const row of countRows) {
    for (const tab of ADMIN_ORDER_TABS) {
      if (ADMIN_TAB_STATUSES[tab].includes(row.status)) {
        if (tab === "completed") {
          counts.completed += Number(row.recentCompletedCnt);
        } else {
          counts[tab] += Number(row.cnt);
        }
        break;
      }
    }
  }

  // List query conditions
  const conditions: SQL[] = [...unitScopeConditions];
  if (input.fiscalPendingOnly) {
    conditions.push(
      inArray(order.status, [...FISCAL_PENDING_ELIGIBLE_STATUSES]),
    );
    conditions.push(eq(order.fiscalStatus, "not_entered"));
  } else {
    const tabStatuses = ADMIN_TAB_STATUSES[input.tab];
    conditions.push(inArray(order.status, [...tabStatuses]));

    if (input.tab === "completed" && !input.dateFrom && !input.dateTo) {
      conditions.push(
        sql`coalesce(${order.completedAt}, ${order.createdAt}) >= ${sevenDaysAgo}`,
      );
    }
  }

  if (input.dateFrom) {
    const startUtc = new Date(`${input.dateFrom}T00:00:00-03:00`);
    if (!Number.isNaN(startUtc.getTime())) {
      conditions.push(gte(order.createdAt, startUtc));
    }
  }

  if (input.dateTo) {
    const endUtc = new Date(`${input.dateTo}T23:59:59.999-03:00`);
    if (!Number.isNaN(endUtc.getTime())) {
      conditions.push(lte(order.createdAt, endUtc));
    }
  }

  if (input.cursor) {
    const cursorDate = new Date(input.cursor);
    if (!Number.isNaN(cursorDate.getTime())) {
      conditions.push(lt(order.createdAt, cursorDate));
    }
  }

  if (input.query && input.query.length > 0) {
    const escaped = input.query.replace(/[%_]/g, "\\$&");
    const pattern = `%${escaped}%`;
    const digits = input.query.replace(/\D/g, "");
    const searchClauses: SQL[] = [
      ilike(order.number, pattern),
      ilike(order.contactName, pattern),
      ilike(order.contactPhone, pattern),
    ];
    if (digits.length >= 3) {
      searchClauses.push(
        sql`regexp_replace(${order.contactPhone}, '[^0-9]', '', 'g') ILIKE ${`%${digits}%`}`,
      );
    }
    conditions.push(or(...searchClauses)!);
  }

  const rows = await db
    .select({
      id: order.id,
      number: order.number,
      unitId: order.unitId,
      status: order.status,
      fiscalStatus: order.fiscalStatus,
      fulfillmentType: order.fulfillmentType,
      paymentMode: order.paymentMode,
      contactName: order.contactName,
      totalCents: order.totalCents,
      revision: order.revision,
      createdAt: order.createdAt,
      expiresAt: order.expiresAt,
    })
    .from(order)
    .where(and(...conditions))
    .orderBy(desc(order.createdAt))
    .limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
  const nextCursor = hasMore
    ? pageRows[pageRows.length - 1]!.createdAt.toISOString()
    : null;

  const orderIds = pageRows.map((r) => r.id);
  const [itemCounts, slaContexts] = await Promise.all([
    orderIds.length > 0
      ? db
          .select({
            orderId: orderItem.orderId,
            totalQty: sql<number>`coalesce(sum(${orderItem.quantity}), 0)::int`,
          })
          .from(orderItem)
          .where(inArray(orderItem.orderId, orderIds))
          .groupBy(orderItem.orderId)
      : Promise.resolve([]),
    loadUnitSlaContextMap(
      pageRows.map((r) => r.unitId),
      db,
    ),
  ]);

  const itemCountByOrder = new Map(
    itemCounts.map((c) => [c.orderId, Number(c.totalQty)]),
  );

  const items: StaffOrderListItemDto[] = pageRows.map((r) => {
    const ctx = slaContexts.get(r.unitId);
    const businessMinutes = ctx
      ? businessMinutesBetween(ctx.hours, ctx.closures, r.createdAt, now)
      : 0;
    const sla = computeOrderSlaStatus(
      businessMinutes,
      ctx?.slaMinutes ?? 30,
      r.status,
    );

    return {
      id: r.id,
      number: r.number,
      unitId: r.unitId,
      unitShortName: ctx?.unitShortName ?? "Unidade",
      status: r.status,
      statusLabel: ORDER_STATUS_LABELS_PT[r.status],
      fiscalStatus: r.fiscalStatus,
      fulfillmentType: r.fulfillmentType,
      paymentMode: r.paymentMode,
      customerFirstName: extractCustomerFirstName(r.contactName),
      itemCount: itemCountByOrder.get(r.id) ?? 0,
      totalCents: r.totalCents,
      revision: r.revision,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
      sla,
    };
  });

  return ok({
    items,
    nextCursor,
    counts,
    fiscalPendingCount,
  });
}

/**
 * Loads full staff order detail by `number` (`SL-000001`) with server-computed
 * `allowedActions` (`nextStatuses` ∩ `authorize`), SLA, resolved staff names,
 * and contact details scoped strictly to authorized unit staff (F3a-04 AC-2, AC-10).
 */
export async function getStaffOrderDetail(
  actor: OrderActor,
  orderNumber: string,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<StaffOrderDetailDto, OrderError>> {
  if (actor.realm !== "staff") {
    return err({
      code: "Forbidden",
      message: "Acesso restrito à equipe.",
    });
  }

  const normalizedNumber = orderNumber.trim().toUpperCase();
  if (!/^SL-\d{6,}$/.test(normalizedNumber)) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [row] = await db
    .select()
    .from(order)
    .where(eq(order.number, normalizedNumber))
    .limit(1);

  if (!row) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  // Cross-unit staff ALWAYS receive NotFound (never Forbidden, AC-2)
  const authz = authorizeStaffOrderAction(actor, "order.view_unit", row.unitId);
  if (isErr(authz)) {
    return authz;
  }

  const [items, history, revisions, slaContexts] = await Promise.all([
    db
      .select()
      .from(orderItem)
      .where(eq(orderItem.orderId, row.id))
      .orderBy(asc(orderItem.productId)),
    db
      .select()
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, row.id))
      .orderBy(asc(orderStatusHistory.createdAt)),
    db
      .select()
      .from(orderRevision)
      .where(eq(orderRevision.orderId, row.id))
      .orderBy(asc(orderRevision.revisionNo)),
    loadUnitSlaContextMap([row.unitId], db),
  ]);

  const staffIds: string[] = [];
  for (const h of history) {
    if (h.actorType === "staff" && h.actorId) {
      staffIds.push(h.actorId);
    }
  }
  for (const rv of revisions) {
    if (rv.actorId) {
      staffIds.push(rv.actorId);
    }
  }
  const staffNames = await getStaffDisplayNames(staffIds, { db });

  const itemNameById = new Map(items.map((i) => [i.id, i.nameSnapshot]));

  const ctx = slaContexts.get(row.unitId);
  const businessMinutes = ctx
    ? businessMinutesBetween(ctx.hours, ctx.closures, row.createdAt, now)
    : 0;
  const sla = computeOrderSlaStatus(
    businessMinutes,
    ctx?.slaMinutes ?? 30,
    row.status,
  );

  const waRes = toWhatsAppNumber(row.contactPhone);
  const allowedActions = computeAllowedStaffOrderActions(actor, row);

  let deliveryAttemptsCount = 0;
  let dispatchNote: string | null = null;
  const mappedHistory = history.map((h) => {
    const isFailedAttempt =
      h.fromStatus === "OUT_FOR_DELIVERY" && h.toStatus === "OUT_FOR_DELIVERY";
    if (isFailedAttempt) {
      deliveryAttemptsCount += 1;
    } else if (
      h.toStatus === "OUT_FOR_DELIVERY" &&
      h.note &&
      h.note !== "shortfall"
    ) {
      dispatchNote = h.note;
    }

    return {
      id: h.id,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actorType: h.actorType,
      actorId: h.actorId,
      actorName:
        h.actorType === "customer"
          ? "Cliente"
          : h.actorType === "system"
            ? "Sistema"
            : h.actorId
              ? (staffNames[h.actorId] ?? "Equipe")
              : "Equipe",
      note: h.note,
      createdAt: h.createdAt.toISOString(),
      entryKind: isFailedAttempt
        ? ("delivery_attempt_failed" as const)
        : ("status_change" as const),
      ...(isFailedAttempt ? { attemptNumber: deliveryAttemptsCount } : {}),
    };
  });

  return ok({
    id: row.id,
    number: row.number,
    unitId: row.unitId,
    unitName: ctx?.unitName ?? "Unidade",
    unitShortName: ctx?.unitShortName ?? "Unidade",
    fulfillmentType: row.fulfillmentType,
    paymentMode: row.paymentMode,
    status: row.status,
    statusLabel: ORDER_STATUS_LABELS_PT[row.status],
    fiscalStatus: row.fiscalStatus,
    trierSaleNumber: row.trierSaleNumber,
    trierInvoiceNumber: row.trierInvoiceNumber,
    trierInvoiceKey: row.trierInvoiceKey,
    hasInvoiceCpf: Boolean(row.invoiceCpfEnc),
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    shippingCents: row.shippingCents,
    totalCents: row.totalCents,
    refundedCents: row.refundedCents,
    storePaymentMethod: row.storePaymentMethod,
    storePaymentAmountCents: row.storePaymentAmountCents,
    storePaymentRecordedAt: row.storePaymentRecordedAt
      ? row.storePaymentRecordedAt.toISOString()
      : null,
    customerNote: row.customerNote,
    deliveryAddress: row.deliveryAddress ?? null,
    deliveryDistanceM: row.deliveryDistanceM,
    deliverySlotStart: row.deliverySlotStart
      ? row.deliverySlotStart.toISOString()
      : null,
    deliverySlotEnd: row.deliverySlotEnd
      ? row.deliverySlotEnd.toISOString()
      : null,
    deliveryApprox: row.deliveryApprox,
    deliveryAttemptsCount,
    dispatchNote,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    readyAt: row.readyAt ? row.readyAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    cancelReason: row.cancelReason,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sla,
    contact: {
      name: row.contactName,
      email: row.contactEmail,
      phone: row.contactPhone,
      whatsappNumber: isOk(waRes) ? waRes.value : null,
    },
    allowedActions,
    items: items.map((i) => ({
      id: i.id,
      productId: i.productId,
      nameSnapshot: i.nameSnapshot,
      eanSnapshot: i.eanSnapshot,
      trierCodeSnapshot: i.trierCodeSnapshot,
      unitPriceCents: i.unitPriceCents,
      originalQuantity: i.originalQuantity,
      quantity: i.quantity,
      lineTotalCents: i.lineTotalCents,
      unavailableReason: i.unavailableReason,
    })),
    history: mappedHistory,
    revisions: revisions.map((rv) => {
      const beforeMap = (rv.before ?? {}) as Record<
        string,
        { quantity: number; lineTotalCents: number }
      >;
      const afterMap = (rv.after ?? {}) as Record<
        string,
        { quantity: number; lineTotalCents: number }
      >;
      const itemDiffs: StaffOrderRevisionItemDiffDto[] = [];
      for (const [itemId, beforeVal] of Object.entries(beforeMap)) {
        const afterVal = afterMap[itemId];
        if (afterVal && afterVal.quantity !== beforeVal.quantity) {
          itemDiffs.push({
            itemId,
            nameSnapshot: itemNameById.get(itemId) ?? "Item",
            qtyBefore: beforeVal.quantity,
            qtyAfter: afterVal.quantity,
            lineTotalBeforeCents: beforeVal.lineTotalCents,
            lineTotalAfterCents: afterVal.lineTotalCents,
          });
        }
      }
      return {
        id: rv.id,
        revisionNo: rv.revisionNo,
        actorId: rv.actorId,
        actorName: rv.actorId ? (staffNames[rv.actorId] ?? "Equipe") : "Equipe",
        reason: rv.reason,
        totalBeforeCents: rv.totalBeforeCents,
        totalAfterCents: rv.totalAfterCents,
        createdAt: rv.createdAt.toISOString(),
        itemDiffs,
      };
    }),
  });
}

/**
 * Returns per-unit counts of `pending` (`PENDING_CONFIRMATION`) and `preparing`
 * (`CONFIRMED_PAY_AT_STORE`, `PAID`, `PREPARING`) orders for `/admin` home cards (F3a-04).
 * Silently filters out any unauthorized unitId.
 */
export async function getAdminOrderUnitCounters(
  actor: OrderActor,
  unitIds: readonly string[],
  deps?: { db?: DbExecutor },
): Promise<AdminOrderUnitCounterDto[]> {
  if (actor.realm !== "staff" || unitIds.length === 0) {
    return [];
  }

  const authorizedUnitIds = unitIds.filter((uid) =>
    isOk(authorizeStaffOrderAction(actor, "order.view_unit", uid)),
  );
  if (authorizedUnitIds.length === 0) {
    return [];
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select({
      unitId: order.unitId,
      status: order.status,
      cnt: sql<number>`count(*)::int`,
    })
    .from(order)
    .where(
      and(
        inArray(order.unitId, authorizedUnitIds),
        inArray(order.status, [
          "PENDING_CONFIRMATION",
          "CONFIRMED_PAY_AT_STORE",
          "PAID",
          "PREPARING",
        ]),
      ),
    )
    .groupBy(order.unitId, order.status);

  const byUnit = new Map<string, AdminOrderUnitCounterDto>();
  for (const uid of authorizedUnitIds) {
    byUnit.set(uid, { unitId: uid, pendingCount: 0, preparingCount: 0 });
  }

  for (const r of rows) {
    const entry = byUnit.get(r.unitId);
    if (!entry) continue;
    if (r.status === "PENDING_CONFIRMATION") {
      entry.pendingCount += Number(r.cnt);
    } else {
      entry.preparingCount += Number(r.cnt);
    }
  }

  return authorizedUnitIds.map((uid) => byUnit.get(uid)!);
}

export interface OrderPaymentContextDto {
  id: string;
  number: string;
  unitId: string;
  customerId: string | null;
  status: OrderStatus;
  totalCents: number;
  refundedCents: number;
  paidAt: Date | null;
  revision: number;
  expiresAt: Date | null;
  hasActiveReservation: boolean;
}

/**
 * Loads minimal normalized order state needed by `modules/payments` without
 * exposing `modules/orders/schema.ts` across module boundaries (F3b-01).
 */
export async function getOrderPaymentContext(
  orderId: string,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<OrderPaymentContextDto | null> {
  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      id: order.id,
      number: order.number,
      unitId: order.unitId,
      customerId: order.customerId,
      status: order.status,
      totalCents: order.totalCents,
      refundedCents: order.refundedCents,
      paidAt: order.paidAt,
      revision: order.revision,
      expiresAt: order.expiresAt,
    })
    .from(order)
    .where(eq(order.id, orderId))
    .limit(1);

  if (!row) return null;

  const activeReservation = await hasActiveReservation("order", row.id, {
    db,
    clock: deps?.clock,
  });

  return {
    ...row,
    hasActiveReservation: activeReservation,
  };
}

export interface OrderBasicMetaDto {
  id: string;
  number: string;
  unitId: string;
  unitName: string;
  status: OrderStatus;
}

/**
 * Loads non-PII order metadata (`id`, `number`, `unitId`, `unitName`, `status`)
 * for batch lookups by `modules/payments` (e.g., `/admin/pagamentos/pendencias`, F3b-05).
 * Strictly contains ZERO customer contact PII.
 */
export async function getOrderBasicMetaMap(
  orderIds: readonly string[],
  deps?: { db?: DbExecutor },
): Promise<Map<string, OrderBasicMetaDto>> {
  const uniqueIds = Array.from(new Set(orderIds));
  if (uniqueIds.length === 0) return new Map();

  const db = deps?.db ?? getDb();
  const rows = await db
    .select({
      id: order.id,
      number: order.number,
      unitId: order.unitId,
      unitName: unit.name,
      status: order.status,
    })
    .from(order)
    .innerJoin(unit, eq(order.unitId, unit.id))
    .where(inArray(order.id, uniqueIds));

  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * Loads the sanitized order summary for `/pagar/[publicId]` (F3b-02 AC-2, AC-3, AC-5).
 * Strictly requires `pay` scope on the matching `publicId` AND `AWAITING_PAYMENT` with `expires_at > now`.
 */
export async function getPayPageOrderByViewer(
  publicId: string,
  viewer: OrderViewer,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<PayPageOrderDto, OrderError>> {
  if (
    !PUBLIC_ORDER_ID_REGEX.test(publicId) ||
    viewer.publicId !== publicId ||
    !viewer.scopes.includes("pay")
  ) {
    return err({ code: "NotFound", message: "Link indisponível." });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [row] = await db
    .select({
      id: order.id,
      publicId: order.publicId,
      number: order.number,
      unitId: order.unitId,
      status: order.status,
      totalCents: order.totalCents,
      expiresAt: order.expiresAt,
    })
    .from(order)
    .where(and(eq(order.id, viewer.orderId), eq(order.publicId, publicId)))
    .limit(1);

  if (
    !row ||
    row.status !== "AWAITING_PAYMENT" ||
    !row.expiresAt ||
    row.expiresAt <= now
  ) {
    return err({ code: "NotFound", message: "Link indisponível." });
  }

  const [items, unitProfile] = await Promise.all([
    db
      .select({
        id: orderItem.id,
        nameSnapshot: orderItem.nameSnapshot,
        quantity: orderItem.quantity,
        lineTotalCents: orderItem.lineTotalCents,
      })
      .from(orderItem)
      .where(eq(orderItem.orderId, row.id))
      .orderBy(asc(orderItem.productId)),
    getUnitProfile(row.unitId, { db }),
  ]);

  return ok({
    orderId: row.id,
    publicId: row.publicId,
    number: row.number,
    status: row.status,
    totalCents: row.totalCents,
    expiresAt: row.expiresAt.toISOString(),
    items: items
      .filter((i) => i.quantity > 0)
      .map((i) => ({
        id: i.id,
        nameSnapshot: i.nameSnapshot,
        quantity: i.quantity,
        lineTotalCents: i.lineTotalCents,
      })),
    unit: {
      name: unitProfile?.name ?? "Santa Luzia Farmácias",
      phone: unitProfile?.phone ?? "",
      whatsapp: unitProfile?.whatsapp ?? "",
    },
  });
}

/**
 * Resolves the payment viewer context for `/pagar/[publicId]` Server Actions (F3b-02).
 * Follows the `resolveCheckoutActor` / `getOrderViewer` pattern so `app/` actions
 * never read session or `sl_oa` cookies directly.
 */
export async function resolvePaymentViewerContext(
  publicId: string,
  deps?: {
    db?: DbExecutor;
    clock?: Clock;
    rawCookie?: string | null;
    cookieSecret?: string;
    customerId?: string | null;
  },
): Promise<{
  viewer: OrderViewer;
  actor: CustomerActor | AnonActor;
  allowAccessLink: boolean;
  rateLimitSubject: string;
} | null> {
  const viewer = await getOrderViewer(publicId, deps);
  if (!viewer) {
    return null;
  }

  if (viewer.via === "customer") {
    const customer = await getCustomerActor({ db: deps?.db });
    if (customer) {
      return {
        viewer,
        actor: customer,
        allowAccessLink: false,
        rateLimitSubject: `cust:${customer.id}`,
      };
    }
  }

  return {
    viewer,
    actor: ANON_ACTOR,
    allowAccessLink: true,
    rateLimitSubject: `oa:${viewer.orderId}`,
  };
}

export {
  exportOrderSubjectData,
  getAdminCustomerDetail,
  hasOpenOrdersForSubject,
  listAdminCustomers,
  type AdminCustomerQueryError,
  type OrderSubjectRef,
} from "./customer-queries";

// ---------------------------------------------------------------------------
// Admin Deliveries Panel & Printable Sheet Queries (F3d-04)
// ---------------------------------------------------------------------------

function parseYmdBounds(dateStr: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/**
 * Lists operational delivery orders (`PAID`, `PREPARING`, `READY`, `OUT_FOR_DELIVERY`)
 * for `/admin/entregas`, strictly scoped to the staff member's authorized units (F3d-04 AC-1, AC-4).
 * Cross-unit `unitId` returns `NotFound` (404).
 */
export async function listStaffDeliveryOrders(
  actor: OrderActor,
  rawInput: ListStaffDeliveryOrdersInput = {},
  deps?: { db?: DbExecutor },
): Promise<Result<StaffDeliveryOrdersListDto, OrderError>> {
  if (actor.realm !== "staff") {
    return err({ code: "Forbidden", message: "Acesso restrito à equipe." });
  }

  const parsed = listStaffDeliveryOrdersInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Filtros de entrega inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();

  let scopedUnitIds: string[];
  if (input.unitId) {
    if (!actor.isAdmin && !actor.unitIds.includes(input.unitId)) {
      return err({ code: "NotFound", message: "Unidade não encontrada." });
    }
    const authz = authorizeStaffOrderAction(actor, "order.view_unit", input.unitId);
    if (isErr(authz)) return authz;
    scopedUnitIds = [input.unitId];
  } else if (actor.isAdmin) {
    const allUnits = await db.select({ id: unit.id }).from(unit);
    scopedUnitIds = allUnits.map((u) => u.id);
  } else {
    scopedUnitIds = [...actor.unitIds];
  }

  if (scopedUnitIds.length === 0) {
    return ok({ items: [], truncated: false, limit: input.limit });
  }

  const conditions: SQL[] = [
    inArray(order.unitId, scopedUnitIds),
    eq(order.fulfillmentType, "delivery"),
    inArray(order.status, [...DELIVERY_PANEL_QUEUE_STATUSES]),
  ];

  if (input.dateFrom) {
    const fromParts = parseYmdBounds(input.dateFrom);
    if (fromParts) {
      const fromUtc = new Date(
        saoPauloLocalToUtcMs(fromParts.year, fromParts.month, fromParts.day, 0),
      );
      conditions.push(gte(order.deliverySlotStart, fromUtc));
    }
  }
  if (input.dateTo) {
    const toParts = parseYmdBounds(input.dateTo);
    if (toParts) {
      const toExclusiveUtc = new Date(
        saoPauloLocalToUtcMs(toParts.year, toParts.month, toParts.day, 24 * 60),
      );
      conditions.push(lt(order.deliverySlotStart, toExclusiveUtc));
    }
  }

  const rows = await db
    .select({
      id: order.id,
      number: order.number,
      unitId: order.unitId,
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      paymentMode: order.paymentMode,
      paidAt: order.paidAt,
      storePaymentRecordedAt: order.storePaymentRecordedAt,
      deliverySlotStart: order.deliverySlotStart,
      deliverySlotEnd: order.deliverySlotEnd,
      deliveryAddress: order.deliveryAddress,
      deliveryDistanceM: order.deliveryDistanceM,
      shippingCents: order.shippingCents,
      deliveryApprox: order.deliveryApprox,
      revision: order.revision,
    })
    .from(order)
    .where(and(...conditions))
    .orderBy(asc(order.deliverySlotStart), asc(order.createdAt))
    .limit(input.limit + 1);

  const truncated = rows.length > input.limit;
  const pageRows = truncated ? rows.slice(0, input.limit) : rows;
  if (pageRows.length === 0) {
    return ok({ items: [], truncated: false, limit: input.limit });
  }

  const orderIds = pageRows.map((r) => r.id);
  const [unitProfiles, itemCounts, historyRows] = await Promise.all([
    listUnitProfiles({ db }),
    db
      .select({
        orderId: orderItem.orderId,
        totalUnits: sql<number>`coalesce(sum(${orderItem.quantity}), 0)::int`,
      })
      .from(orderItem)
      .where(inArray(orderItem.orderId, orderIds))
      .groupBy(orderItem.orderId),
    db
      .select({
        orderId: orderStatusHistory.orderId,
        fromStatus: orderStatusHistory.fromStatus,
        toStatus: orderStatusHistory.toStatus,
        note: orderStatusHistory.note,
      })
      .from(orderStatusHistory)
      .where(
        and(
          inArray(orderStatusHistory.orderId, orderIds),
          eq(orderStatusHistory.toStatus, "OUT_FOR_DELIVERY"),
        ),
      )
      .orderBy(asc(orderStatusHistory.createdAt)),
  ]);

  const unitShortNameMap = new Map(unitProfiles.map((u) => [u.unitId, u.shortName]));
  const itemCountMap = new Map(itemCounts.map((c) => [c.orderId, Number(c.totalUnits)]));
  const attemptsMap = new Map<string, number>();
  const dispatchNoteMap = new Map<string, string>();
  for (const h of historyRows) {
    if (h.fromStatus === "OUT_FOR_DELIVERY") {
      attemptsMap.set(h.orderId, (attemptsMap.get(h.orderId) ?? 0) + 1);
    } else if (h.note && h.note !== "shortfall") {
      dispatchNoteMap.set(h.orderId, h.note);
    }
  }

  const items: StaffDeliveryOrderListItemDto[] = pageRows.map((row) => {
    const formatted = formatFullDeliveryAddress(row.deliveryAddress);
    const fullAllowed = computeAllowedStaffOrderActions(actor, row);
    return {
      id: row.id,
      number: row.number,
      unitId: row.unitId,
      unitShortName: unitShortNameMap.get(row.unitId) ?? "Unidade",
      status: row.status,
      statusLabel: ORDER_STATUS_LABELS_PT[row.status],
      deliverySlotStart: row.deliverySlotStart
        ? row.deliverySlotStart.toISOString()
        : null,
      deliverySlotEnd: row.deliverySlotEnd
        ? row.deliverySlotEnd.toISOString()
        : null,
      neighborhood: formatted?.neighborhood || null,
      deliveryDistanceM: row.deliveryDistanceM,
      shippingCents: row.shippingCents,
      deliveryApprox: row.deliveryApprox,
      revision: row.revision,
      itemCount: itemCountMap.get(row.id) ?? 0,
      deliveryAttemptsCount: attemptsMap.get(row.id) ?? 0,
      dispatchNote: dispatchNoteMap.get(row.id) ?? null,
      allowedActions: {
        canStartPreparing: fullAllowed.canStartPreparing,
        canMarkOutForDelivery: fullAllowed.canMarkOutForDelivery,
        canRecordDeliveryAttemptFailed:
          fullAllowed.canRecordDeliveryAttemptFailed,
        canComplete: fullAllowed.canComplete,
        canRescheduleDelivery: fullAllowed.canRescheduleDelivery,
      },
    };
  });

  return ok({ items, truncated, limit: input.limit });
}

/**
 * Loads the strictly minimal printable courier sheet for `/admin/pedidos/[number]/entrega`
 * (F3d-04 AC-4, AC-5, Decision g).
 *
 * - Returns `NotFound` (404) for missing orders, cross-unit staff, OR pickup orders.
 * - Strictly excludes customer e-mail, product names, unit prices, and order total.
 */
export async function getStaffDeliverySheet(
  actor: OrderActor,
  orderNumber: string,
  deps?: { db?: DbExecutor },
): Promise<Result<StaffDeliverySheetDto, OrderError>> {
  if (actor.realm !== "staff") {
    return err({ code: "Forbidden", message: "Acesso restrito à equipe." });
  }

  const normalizedNumber = orderNumber.trim().toUpperCase();
  if (!/^SL-\d{6,}$/.test(normalizedNumber)) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      id: order.id,
      number: order.number,
      unitId: order.unitId,
      fulfillmentType: order.fulfillmentType,
      paymentMode: order.paymentMode,
      status: order.status,
      paidAt: order.paidAt,
      contactName: order.contactName,
      contactPhone: order.contactPhone,
      customerNote: order.customerNote,
      deliveryAddress: order.deliveryAddress,
      deliverySlotStart: order.deliverySlotStart,
      deliverySlotEnd: order.deliverySlotEnd,
    })
    .from(order)
    .where(eq(order.number, normalizedNumber))
    .limit(1);

  if (!row || row.fulfillmentType !== "delivery") {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const authz = authorizeStaffOrderAction(actor, "order.view_unit", row.unitId);
  if (isErr(authz)) return authz;

  const [unitProfile, itemAgg, historyRows] = await Promise.all([
    getUnitProfile(row.unitId, { db }),
    db
      .select({
        totalUnits: sql<number>`coalesce(sum(${orderItem.quantity}), 0)::int`,
        activeLines: sql<number>`count(*) filter (where ${orderItem.quantity} > 0)::int`,
      })
      .from(orderItem)
      .where(eq(orderItem.orderId, row.id)),
    db
      .select({
        fromStatus: orderStatusHistory.fromStatus,
        toStatus: orderStatusHistory.toStatus,
        note: orderStatusHistory.note,
        createdAt: orderStatusHistory.createdAt,
      })
      .from(orderStatusHistory)
      .where(
        and(
          eq(orderStatusHistory.orderId, row.id),
          eq(orderStatusHistory.toStatus, "OUT_FOR_DELIVERY"),
        ),
      )
      .orderBy(asc(orderStatusHistory.createdAt)),
  ]);

  let dispatchNote: string | null = null;
  const deliveryAttemptNotes: Array<{
    attemptNumber: number;
    note: string;
    createdAt: string;
  }> = [];

  for (const h of historyRows) {
    if (h.fromStatus === "OUT_FOR_DELIVERY") {
      if (h.note) {
        deliveryAttemptNotes.push({
          attemptNumber: deliveryAttemptNotes.length + 1,
          note: h.note,
          createdAt: h.createdAt.toISOString(),
        });
      }
    } else if (h.note && h.note !== "shortfall") {
      dispatchNote = h.note;
    }
  }

  const formattedAddress = formatFullDeliveryAddress(row.deliveryAddress);
  const paidOnline =
    row.paymentMode === "online" &&
    (row.paidAt !== null ||
      row.status === "PAID" ||
      row.status === "PREPARING" ||
      row.status === "OUT_FOR_DELIVERY" ||
      row.status === "COMPLETED");

  return ok({
    orderId: row.id,
    number: row.number,
    unitId: row.unitId,
    unitName: unitProfile?.name ?? "Santa Luzia Farmácias",
    status: row.status,
    statusLabel: ORDER_STATUS_LABELS_PT[row.status],
    paidOnline,
    contactName: row.contactName,
    contactPhone: row.contactPhone,
    whatsappUrl: buildDeliveryWhatsAppLink(row.contactPhone, row.number),
    googleMapsUrl: buildGoogleMapsSearchUrl(row.deliveryAddress),
    addressLine1: formattedAddress?.line1 ?? "Endereço não informado",
    addressLine2: formattedAddress?.line2 ?? "",
    addressReference: formattedAddress?.reference ?? null,
    deliverySlotStart: row.deliverySlotStart
      ? row.deliverySlotStart.toISOString()
      : null,
    deliverySlotEnd: row.deliverySlotEnd
      ? row.deliverySlotEnd.toISOString()
      : null,
    customerNote: row.customerNote,
    dispatchNote,
    deliveryAttemptNotes,
    totalUnits: Number(itemAgg[0]?.totalUnits ?? 0),
    itemLinesCount: Number(itemAgg[0]?.activeLines ?? 0),
  });
}
