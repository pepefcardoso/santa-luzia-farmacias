import "server-only";
import { and, asc, desc, eq, ilike, inArray, lt, or, type SQL } from "drizzle-orm";
import { cookies as nextCookies } from "next/headers";
import { ORDER_ACCESS_COOKIE_NAME } from "@/lib/auth-constants";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import {
  getOrderAccessCookieSecret,
  readOrderAccessCookie,
} from "@/lib/signed-cookie";
import { systemClock, type Clock } from "@/lib/time";
import { authorize, getCustomerActor } from "@/modules/identity/queries";
import { getSetting, getUnitProfile } from "@/modules/settings/queries";
import {
  listOrdersInputSchema,
  ORDER_REASON_CODES,
  PUBLIC_ORDER_ID_REGEX,
  type ListOrdersInput,
  type OrderAccessScope,
  type OrderDetailDto,
  type OrderEmailContextDto,
  type OrderError,
  type OrderListGroup,
  type OrderReasonCode,
  type OrderStatus,
  type OrderSummaryDto,
  type OrderViewer,
  type PublicOrderDto,
} from "./dto";
import {
  ORDER_REASON_LABELS_PT,
  ORDER_STATUS_LABELS_PT,
} from "./notifications";
import { authorizeStaffOrderAction, type OrderActor } from "./policies";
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
    timeline: history.map((h) => ({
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
      status: order.status,
      totalCents: order.totalCents,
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
    status: row.status,
    totalCents: row.totalCents,
    pickupHoldHours,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    reasonCode: isReasonCode(row.cancelReason) ? row.cancelReason : null,
    revision: row.revision,
  };
}
