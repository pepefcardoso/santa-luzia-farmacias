import "server-only";
import { and, asc, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { saoPauloLocalToUtcMs } from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { getUnitProfile, listUnitProfiles } from "@/modules/settings/queries";
import { buildDeliveryWhatsAppLink, buildGoogleMapsSearchUrl, DELIVERY_PANEL_QUEUE_STATUSES, formatFullDeliveryAddress, listStaffDeliveryOrdersInputSchema, type OrderError, type StaffDeliveryOrderListItemDto, type StaffDeliveryOrdersListDto, type StaffDeliverySheetDto, type ListStaffDeliveryOrdersInput } from "../dto";
import { ORDER_STATUS_LABELS_PT } from "../notifications";
import { authorizeStaffOrderAction, computeAllowedStaffOrderActions, type OrderActor } from "../policies";
import { order, orderItem, orderStatusHistory } from "../schema";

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
