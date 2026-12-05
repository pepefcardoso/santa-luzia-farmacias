import "server-only";
import { and, desc, eq, inArray, isNotNull, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import {
  adminCustomerSearchSchema,
  buildContactDedupeKey,
  isAnonymizedContactEmail,
  MAX_ADMIN_CUSTOMERS_LIMIT,
  normalizeContactEmail,
  normalizeContactPhone,
  OPEN_ORDER_STATUSES_FOR_ERASURE,
  type AdminCustomerDetailDto,
  type AdminCustomerListDto,
  type AdminCustomerSummaryDto,
  type OrderPrivacyExportDto,
} from "./customer-contacts";
import { order, orderItem } from "./schema";

export interface AdminCustomerQueryError {
  code: "FORBIDDEN" | "INVALID_INPUT" | "NOT_FOUND";
  message: string;
}

function resolveAuthorizedUnitScope(
  actor: Actor,
  requestedUnitId?: string,
): Result<{ scopeUnitIds: string[] | null }, AdminCustomerQueryError> {
  if (actor.realm !== "staff") {
    return err({ code: "FORBIDDEN", message: "Acesso negado." });
  }

  if (requestedUnitId) {
    const authz = authorize(actor, "customer.list_view", {
      unitId: requestedUnitId,
    });
    if (isErr(authz)) {
      return err({ code: "FORBIDDEN", message: authz.error.message });
    }
    return ok({ scopeUnitIds: [requestedUnitId] });
  }

  if (actor.isAdmin) {
    const authz = authorize(actor, "customer.list_view");
    if (isErr(authz)) {
      return err({ code: "FORBIDDEN", message: authz.error.message });
    }
    return ok({ scopeUnitIds: null });
  }

  if (actor.unitIds.length === 0) {
    return err({
      code: "FORBIDDEN",
      message: "Acesso negado para esta unidade.",
    });
  }

  for (const uid of actor.unitIds) {
    const authz = authorize(actor, "customer.list_view", { unitId: uid });
    if (isErr(authz)) {
      return err({ code: "FORBIDDEN", message: authz.error.message });
    }
  }

  return ok({ scopeUnitIds: [...actor.unitIds] });
}

/**
 * Lists distinct contacts derived from orders within the actor's authorized units (F3a-07 AC-1, AC-7).
 * Manager: only assigned units. Admin: all units (or selected unit). Attendant/pharmacist: denied.
 * Capped at `MAX_ADMIN_CUSTOMERS_LIMIT` (50) with no unbounded pagination or bulk export.
 */
export async function listAdminCustomers(
  actor: Actor,
  rawInput: unknown = {},
  deps?: { db?: DbExecutor },
): Promise<Result<AdminCustomerListDto, AdminCustomerQueryError>> {
  const parsed = adminCustomerSearchSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Parâmetros de busca inválidos.",
    });
  }

  const scope = resolveAuthorizedUnitScope(actor, parsed.data.unitId);
  if (isErr(scope)) {
    return scope;
  }

  const db = deps?.db ?? getDb();
  const unitRows = await db
    .select({ id: unit.id, shortName: unit.shortName })
    .from(unit);
  const unitNameMap = new Map(unitRows.map((u) => [u.id, u.shortName]));

  const whereClause =
    scope.value.scopeUnitIds !== null
      ? inArray(order.unitId, scope.value.scopeUnitIds)
      : undefined;

  const orderRows = await db
    .select({
      id: order.id,
      unitId: order.unitId,
      customerId: order.customerId,
      contactName: order.contactName,
      contactEmail: order.contactEmail,
      contactPhone: order.contactPhone,
      createdAt: order.createdAt,
    })
    .from(order)
    .where(whereClause)
    .orderBy(desc(order.createdAt));

  interface Acc {
    id: string;
    contactName: string;
    contactEmail: string;
    contactPhone: string;
    customerId: string | null;
    orderCount: number;
    lastOrderAt: Date;
    unitIds: Set<string>;
  }

  const grouped = new Map<string, Acc>();

  for (const row of orderRows) {
    if (isAnonymizedContactEmail(row.contactEmail)) {
      continue;
    }
    const key = buildContactDedupeKey(row.contactEmail, row.contactPhone);
    if (!key) {
      continue;
    }

    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        id: row.id,
        contactName: row.contactName,
        contactEmail: row.contactEmail,
        contactPhone: row.contactPhone,
        customerId: row.customerId,
        orderCount: 1,
        lastOrderAt: row.createdAt,
        unitIds: new Set([row.unitId]),
      });
    } else {
      existing.orderCount += 1;
      if (!existing.customerId && row.customerId) {
        existing.customerId = row.customerId;
      }
      existing.unitIds.add(row.unitId);
    }
  }

  const rawQuery = parsed.data.query?.trim() ?? "";
  const lowerQuery = rawQuery.toLowerCase();
  const digitsQuery = normalizeContactPhone(rawQuery);

  const matched: AdminCustomerSummaryDto[] = [];

  for (const entry of grouped.values()) {
    if (rawQuery.length > 0) {
      const nameMatch = entry.contactName.toLowerCase().includes(lowerQuery);
      const emailMatch = entry.contactEmail.toLowerCase().includes(lowerQuery);
      const phoneMatch =
        digitsQuery.length > 0 &&
        normalizeContactPhone(entry.contactPhone).includes(digitsQuery);

      if (!nameMatch && !emailMatch && !phoneMatch) {
        continue;
      }
    }

    matched.push({
      id: entry.id,
      contactName: entry.contactName,
      contactEmail: entry.contactEmail,
      contactPhone: entry.contactPhone,
      customerId: entry.customerId,
      orderCount: entry.orderCount,
      lastOrderAt: entry.lastOrderAt.toISOString(),
      unitShortNames: Array.from(entry.unitIds)
        .map((uid) => unitNameMap.get(uid) ?? uid)
        .sort(),
    });
  }

  return ok({
    items: matched.slice(0, MAX_ADMIN_CUSTOMERS_LIMIT),
    totalMatched: matched.length,
    limit: MAX_ADMIN_CUSTOMERS_LIMIT,
    truncated: matched.length > MAX_ADMIN_CUSTOMERS_LIMIT,
  });
}

const uuidSchema = z.uuid();

/**
 * Returns detail and authorized orders for a contact identified by its opaque anchor order UUID (F3a-07 AC-1, AC-7).
 * Returns `NOT_FOUND` (404) if the anchor order does not exist OR belongs to a unit outside the manager's scope (IDOR protection).
 */
export async function getAdminCustomerDetail(
  actor: Actor,
  anchorOrderId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<AdminCustomerDetailDto, AdminCustomerQueryError>> {
  if (actor.realm !== "staff") {
    return err({ code: "FORBIDDEN", message: "Acesso negado." });
  }

  // First check whether the actor has `customer.list_view` at all (denies attendant/pharmacist)
  const baseScope = resolveAuthorizedUnitScope(actor);
  if (isErr(baseScope)) {
    return baseScope;
  }

  if (!uuidSchema.safeParse(anchorOrderId).success) {
    return err({ code: "NOT_FOUND", message: "Cliente não encontrado." });
  }

  const db = deps?.db ?? getDb();
  const [anchor] = await db
    .select({
      id: order.id,
      unitId: order.unitId,
      customerId: order.customerId,
      contactName: order.contactName,
      contactEmail: order.contactEmail,
      contactPhone: order.contactPhone,
    })
    .from(order)
    .where(eq(order.id, anchorOrderId))
    .limit(1);

  if (!anchor || isAnonymizedContactEmail(anchor.contactEmail)) {
    return err({ code: "NOT_FOUND", message: "Cliente não encontrado." });
  }

  // Unit-level IDOR check: out-of-scope resource returns 404 (NOT_FOUND)
  const unitAuthz = authorize(actor, "customer.list_view", {
    unitId: anchor.unitId,
  });
  if (isErr(unitAuthz)) {
    return err({ code: "NOT_FOUND", message: "Cliente não encontrado." });
  }

  const normEmail = normalizeContactEmail(anchor.contactEmail);
  const normPhone = normalizeContactPhone(anchor.contactPhone);

  const matchConditions: SQL[] = [];
  if (anchor.customerId) {
    matchConditions.push(eq(order.customerId, anchor.customerId));
  }
  if (normEmail && !isAnonymizedContactEmail(normEmail)) {
    matchConditions.push(eq(sql`lower(${order.contactEmail})`, normEmail));
  }

  const scopeConditions: SQL[] = [];
  if (baseScope.value.scopeUnitIds !== null) {
    scopeConditions.push(inArray(order.unitId, baseScope.value.scopeUnitIds));
  }

  const candidateOrders = await db
    .select({
      id: order.id,
      number: order.number,
      unitId: order.unitId,
      customerId: order.customerId,
      contactName: order.contactName,
      contactEmail: order.contactEmail,
      contactPhone: order.contactPhone,
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      paymentMode: order.paymentMode,
      totalCents: order.totalCents,
      createdAt: order.createdAt,
    })
    .from(order)
    .where(
      and(
        ...scopeConditions,
        matchConditions.length > 0 ? or(...matchConditions) : eq(order.id, anchor.id),
      ),
    )
    .orderBy(desc(order.createdAt));

  // If no email was present, also match by normalized phone in memory within scope
  const matchedOrders =
    matchConditions.length > 0
      ? candidateOrders
      : candidateOrders.filter(
          (o) => normalizeContactPhone(o.contactPhone) === normPhone,
        );

  const unitRows = await db
    .select({ id: unit.id, shortName: unit.shortName })
    .from(unit);
  const unitNameMap = new Map(unitRows.map((u) => [u.id, u.shortName]));

  const linkedCustomerId =
    anchor.customerId ?? matchedOrders.find((o) => o.customerId)?.customerId ?? null;

  return ok({
    id: anchor.id,
    contactName: anchor.contactName,
    contactEmail: anchor.contactEmail,
    contactPhone: anchor.contactPhone,
    customerId: linkedCustomerId,
    orders: matchedOrders.map((o) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      fulfillmentType: o.fulfillmentType,
      paymentMode: o.paymentMode,
      totalCents: o.totalCents,
      unitId: o.unitId,
      unitShortName: unitNameMap.get(o.unitId) ?? o.unitId,
      createdAt: o.createdAt.toISOString(),
    })),
  });
}

export interface OrderSubjectRef {
  customerId?: string | null;
  contactEmail?: string | null;
}

export function buildOrderSubjectMatchClause(
  subject: OrderSubjectRef,
): SQL | null {
  const conditions: SQL[] = [];
  if (subject.customerId) {
    conditions.push(eq(order.customerId, subject.customerId));
  }
  if (subject.contactEmail) {
    const normalized = normalizeContactEmail(subject.contactEmail);
    if (normalized && !isAnonymizedContactEmail(normalized)) {
      conditions.push(eq(sql`lower(${order.contactEmail})`, normalized));
    }
  }
  if (conditions.length === 0) {
    return null;
  }
  return conditions.length === 1 ? conditions[0]! : or(...conditions)!;
}

/**
 * Checks whether a data subject (by `customerId` and/or normalized `contactEmail`) has any
 * open (non-terminal) order blocking LGPD erasure (F3a-07 AC-5 & F1-08 self-service).
 *
 * Open statuses: `PENDING_CONFIRMATION`, `AWAITING_PAYMENT`, `CONFIRMED_PAY_AT_STORE`,
 * `PAID`, `PREPARING`, `READY`, `OUT_FOR_DELIVERY`, plus `CANCELLED` paid orders awaiting refund.
 */
export async function hasOpenOrdersForSubject(
  db: DbExecutor,
  subject: OrderSubjectRef,
): Promise<{ hasOpenOrders: boolean; openCount: number }> {
  const matchClause = buildOrderSubjectMatchClause(subject);
  if (!matchClause) {
    return { hasOpenOrders: false, openCount: 0 };
  }

  const openCondition = or(
    inArray(order.status, [...OPEN_ORDER_STATUSES_FOR_ERASURE]),
    and(
      eq(order.status, "CANCELLED"),
      isNotNull(order.paidAt),
      lt(order.refundedCents, order.totalCents),
    ),
  );

  const [row] = await db
    .select({ cnt: sql<number>`count(*)::int` })
    .from(order)
    .where(and(matchClause, openCondition));

  const openCount = Number(row?.cnt ?? 0);
  return { hasOpenOrders: openCount > 0, openCount };
}

/**
 * Exports all orders and items belonging strictly to a data subject (by `customerId` and/or
 * normalized `contactEmail`) for LGPD export (F3a-07 AC-3).
 * Never exports `invoice_cpf_enc` or `order_access_token`.
 */
export async function exportOrderSubjectData(
  db: DbExecutor,
  subject: OrderSubjectRef,
): Promise<OrderPrivacyExportDto[]> {
  const matchClause = buildOrderSubjectMatchClause(subject);
  if (!matchClause) {
    return [];
  }

  const orderRows = await db
    .select({
      id: order.id,
      number: order.number,
      status: order.status,
      fulfillmentType: order.fulfillmentType,
      paymentMode: order.paymentMode,
      contactName: order.contactName,
      contactEmail: order.contactEmail,
      contactPhone: order.contactPhone,
      customerNote: order.customerNote,
      deliveryAddress: order.deliveryAddress,
      subtotalCents: order.subtotalCents,
      discountCents: order.discountCents,
      shippingCents: order.shippingCents,
      totalCents: order.totalCents,
      refundedCents: order.refundedCents,
      createdAt: order.createdAt,
    })
    .from(order)
    .where(matchClause)
    .orderBy(desc(order.createdAt));

  if (orderRows.length === 0) {
    return [];
  }

  const orderIds = orderRows.map((o) => o.id);
  const itemRows = await db
    .select({
      id: orderItem.id,
      orderId: orderItem.orderId,
      nameSnapshot: orderItem.nameSnapshot,
      eanSnapshot: orderItem.eanSnapshot,
      unitPriceCents: orderItem.unitPriceCents,
      originalQuantity: orderItem.originalQuantity,
      quantity: orderItem.quantity,
      lineTotalCents: orderItem.lineTotalCents,
      unavailableReason: orderItem.unavailableReason,
    })
    .from(orderItem)
    .where(inArray(orderItem.orderId, orderIds));

  const itemsByOrder = new Map<string, OrderPrivacyExportDto["items"]>();
  for (const it of itemRows) {
    const arr = itemsByOrder.get(it.orderId) ?? [];
    arr.push({
      id: it.id,
      nameSnapshot: it.nameSnapshot,
      eanSnapshot: it.eanSnapshot,
      unitPriceCents: it.unitPriceCents,
      originalQuantity: it.originalQuantity,
      quantity: it.quantity,
      lineTotalCents: it.lineTotalCents,
      unavailableReason: it.unavailableReason,
    });
    itemsByOrder.set(it.orderId, arr);
  }

  return orderRows.map((o) => ({
    id: o.id,
    number: o.number,
    status: o.status,
    fulfillmentType: o.fulfillmentType,
    paymentMode: o.paymentMode,
    contactName: o.contactName,
    contactEmail: o.contactEmail,
    contactPhone: o.contactPhone,
    customerNote: o.customerNote,
    deliveryAddress: o.deliveryAddress ?? null,
    subtotalCents: o.subtotalCents,
    discountCents: o.discountCents,
    shippingCents: o.shippingCents,
    totalCents: o.totalCents,
    refundedCents: o.refundedCents,
    createdAt: o.createdAt.toISOString(),
    items: itemsByOrder.get(o.id) ?? [],
  }));
}
