import "server-only";
import { and, asc, desc, eq, gte, ilike, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { businessMinutesBetween } from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, isOk, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { authorize, getStaffDisplayNames } from "@/modules/identity/queries";
import { getSetting, getUnitHours, listUnitClosures } from "@/modules/settings/queries";
import { ADMIN_ORDER_TABS, ADMIN_TAB_STATUSES, computeOrderSlaStatus, extractCustomerFirstName, FISCAL_PENDING_ELIGIBLE_STATUSES, listStaffOrdersInputSchema, toWhatsAppNumber, type AdminOrderUnitCounterDto, type ListStaffOrdersInput, type OrderError, type StaffOrderDetailDto, type StaffOrderListItemDto, type StaffOrderListPageDto, type StaffOrderRevisionItemDiffDto, type StaffOrderTabCountsDto } from "../dto";
import { ORDER_STATUS_LABELS_PT } from "../notifications";
import { authorizeStaffOrderAction, computeAllowedStaffOrderActions, type OrderActor } from "../policies";
import { order, orderItem, orderRevision, orderStatusHistory } from "../schema";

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
  alertMinutes: number;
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
      const [hours, closures, slaMinutes, alertMinutes] = await Promise.all([
        getUnitHours(uid, { db }),
        listUnitClosures({ unitId: uid, includeGlobal: true, db }),
        getSetting("orders.confirmSlaMinutes", {
          unitId: uid,
          fresh: true,
          db,
        }),
        getSetting("orders.confirmationAlertMinutes", {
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
          alertMinutes,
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
      ctx?.slaMinutes ?? 60,
      r.status,
      ctx?.alertMinutes,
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
    ctx?.slaMinutes ?? 60,
    row.status,
    ctx?.alertMinutes,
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
