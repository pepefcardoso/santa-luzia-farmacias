import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { cookies as nextCookies } from "next/headers";
import { ORDER_ACCESS_COOKIE_NAME } from "@/lib/auth-constants";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, ok, type Result } from "@/lib/result";
import { getOrderAccessCookieSecret, readOrderAccessCookie } from "@/lib/signed-cookie";
import { systemClock, type Clock } from "@/lib/time";
import { maskDeliveryAddress } from "@/modules/fulfillment/dto";
import { getCustomerActor } from "@/modules/identity/queries";
import { getSetting, getUnitProfile } from "@/modules/settings/queries";
import { ORDER_REASON_CODES, PUBLIC_ORDER_ID_REGEX, type OrderAccessScope, type OrderEmailContextDto, type OrderError, type OrderReasonCode, type OrderViewer, type PublicOrderDto } from "../dto";
import { ORDER_REASON_LABELS_PT, ORDER_STATUS_LABELS_PT } from "../notifications";
import { order, orderItem, orderStatusHistory } from "../schema";
import { isTerminalStatus } from "../state-machine";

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
