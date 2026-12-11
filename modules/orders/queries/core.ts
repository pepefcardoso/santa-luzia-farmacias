import "server-only";
import { and, asc, desc, eq, ilike, inArray, lt, or, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize } from "@/modules/identity/queries";
import { listOrdersInputSchema, type ListOrdersInput, type OrderDetailDto, type OrderError, type OrderListGroup, type OrderStatus, type OrderSummaryDto } from "../dto";
import { authorizeStaffOrderAction, type OrderActor } from "../policies";
import { order, orderItem, orderRevision, orderStatusHistory } from "../schema";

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
