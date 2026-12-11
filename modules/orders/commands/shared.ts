import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import type { AppDatabase } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, ok, type Result } from "@/lib/result";
import type { Clock } from "@/lib/time";
import { getStaffDisplayNames } from "@/modules/identity/queries";
import type { JobQueue } from "@/modules/jobs/dto";
import { isOnlineCardAvailable, isOnlinePixAvailable } from "@/modules/payments/queries";
import type { CreateOrderInput, OrderDto, OrderError, OrderItemDto, OrderStatus } from "../dto";
import { getOrderActorMeta, type OrderActor } from "../policies";
import { order, orderItem, orderRevision, orderStatusHistory, type OrderItemRow, type OrderRow } from "../schema";
import { assertValidOrderTransition, InvalidTransitionError } from "../state-machine";

/**
 * Reservation extension horizon when an order enters `PREPARING` or `PAID` (F3a-01 AC-16).
 * 90 days ensures `expireReservations` running 30 days later will never release an active
 * preparing/paid order reservation while still keeping a finite safety-net expiry.
 */
export const PREPARING_RESERVATION_HOLD_MS = 90 * 24 * 60 * 60 * 1_000;

export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = [
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "CONFIRMED_PAY_AT_STORE",
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
];

export class SlotReservationAbortError extends Error {
  constructor(readonly orderError: OrderError) {
    super(orderError.message);
    this.name = "SlotReservationAbortError";
  }
}

export async function isAnyOnlinePaymentAvailable(deps: {
  db: DbExecutor;
  clock: Clock;
  env?: Record<string, string | undefined>;
}): Promise<boolean> {
  const [pix, card] = await Promise.all([
    isOnlinePixAvailable(deps),
    isOnlineCardAvailable(deps),
  ]);
  return pix || card;
}

export interface OrderCommandDeps {
  db?: AppDatabase;
  clock?: Clock;
  jobQueue?: JobQueue;
  baseUrl?: string;
  /** Optional optimistic concurrency guard for staff panel actions (F3a-04 AC-4). */
  expectedStatus?: OrderStatus;
  /** Optional optimistic concurrency guard for staff panel actions (F3a-04 AC-4). */
  expectedRevision?: number;
  /** Optional 32-byte encryption key override (tests only; production lazily reads FIELD_ENCRYPTION_KEY). */
  encryptionKey?: Buffer;
  /** Optional env override (used in tests for payment provider availability checks). */
  env?: Record<string, string | undefined>;
}

/**
 * Resolves the display name of whoever most recently modified an order (history or revision)
 * for staff conflict messages ("Pedido alterado por <nome>; recarregue", F3a-04 AC-4).
 */
export async function resolveLastOrderModifierName(
  tx: DbExecutor,
  orderId: string,
): Promise<string> {
  const [[latestHistory], [latestRevision]] = await Promise.all([
    tx
      .select({
        actorType: orderStatusHistory.actorType,
        actorId: orderStatusHistory.actorId,
        createdAt: orderStatusHistory.createdAt,
      })
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, orderId))
      .orderBy(desc(orderStatusHistory.createdAt), desc(orderStatusHistory.id))
      .limit(1),
    tx
      .select({
        actorId: orderRevision.actorId,
        createdAt: orderRevision.createdAt,
      })
      .from(orderRevision)
      .where(eq(orderRevision.orderId, orderId))
      .orderBy(desc(orderRevision.createdAt), desc(orderRevision.revisionNo))
      .limit(1),
  ]);

  let actorType: "staff" | "customer" | "system" = "staff";
  let actorId: string | null = null;

  if (
    latestRevision &&
    (!latestHistory || latestRevision.createdAt >= latestHistory.createdAt)
  ) {
    actorType = "staff";
    actorId = latestRevision.actorId;
  } else if (latestHistory) {
    actorType = latestHistory.actorType;
    actorId = latestHistory.actorId;
  }

  if (actorType === "customer") return "o cliente";
  if (actorType === "system") return "o sistema";
  if (actorId) {
    const names = await getStaffDisplayNames([actorId], { db: tx });
    const resolved = names[actorId];
    if (resolved) {
      return resolved;
    }
  }
  return "outro usuário";
}

export async function buildConflictError(
  tx: DbExecutor,
  orderId: string,
): Promise<Result<never, OrderError>> {
  const changedByName = await resolveLastOrderModifierName(tx, orderId);
  return err({
    code: "StaleTransition",
    message: `Pedido alterado por ${changedByName}; recarregue`,
    changedByName,
  });
}

export async function checkOptimisticLock(
  tx: DbExecutor,
  current: OrderRow,
  expected?: { expectedStatus?: OrderStatus; expectedRevision?: number },
): Promise<Result<true, OrderError>> {
  if (
    expected?.expectedStatus !== undefined &&
    current.status !== expected.expectedStatus
  ) {
    return buildConflictError(tx, current.id);
  }
  if (
    expected?.expectedRevision !== undefined &&
    current.revision !== expected.expectedRevision
  ) {
    return buildConflictError(tx, current.id);
  }
  return ok(true);
}

/**
 * Generates a 128-bit cryptographically random URL-safe public order ID (F3a-01 AC-15).
 */
export function generateOrderPublicId(): string {
  return randomBytes(16).toString("base64url");
}

/**
 * Computes a deterministic HMAC-SHA256 request hash over the normalized `createOrder`
 * payload for scoped idempotency conflict detection (F3a-01 AC-14).
 */
export function computeOrderRequestHash(input: CreateOrderInput): string {
  const normalizedItems = [...input.items]
    .reduce<Map<string, number>>((acc, item) => {
      acc.set(item.productId, (acc.get(item.productId) ?? 0) + item.quantity);
      return acc;
    }, new Map())
    .entries();

  const sortedItems = Array.from(normalizedItems).sort(([a], [b]) =>
    a.localeCompare(b),
  );

  const canonical = JSON.stringify({
    unitId: input.unitId,
    fulfillmentType: input.fulfillmentType,
    paymentMode: input.paymentMode,
    contact: {
      name: input.contact.name.trim(),
      email: input.contact.email.trim().toLowerCase(),
      phone: input.contact.phone.trim(),
    },
    note: input.note?.trim() ?? null,
    // F3a-05 AC-2: NEVER include raw CPF in requestHash — only a presence boolean
    hasInvoiceCpf: Boolean(input.invoiceCpf),
    items: sortedItems,
    ...(input.fulfillmentType === "delivery" && input.delivery
      ? {
          delivery: {
            savedAddressId: input.delivery.savedAddressId ?? null,
            cep: input.delivery.addressSnapshot.cep,
            number: input.delivery.addressSnapshot.number.trim().toLowerCase(),
            complement:
              input.delivery.addressSnapshot.complement?.trim().toLowerCase() ??
              null,
            reference:
              input.delivery.addressSnapshot.reference?.trim().toLowerCase() ??
              null,
            slot: {
              date: input.delivery.slot.date,
              starts: input.delivery.slot.starts,
              ends: input.delivery.slot.ends,
            },
          },
        }
      : {}),
  });

  return createHash("sha256").update(canonical).digest("hex");
}

export function hashesMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function mapOrderItem(row: OrderItemRow): OrderItemDto {
  return {
    id: row.id,
    productId: row.productId,
    nameSnapshot: row.nameSnapshot,
    eanSnapshot: row.eanSnapshot,
    trierCodeSnapshot: row.trierCodeSnapshot,
    unitPriceCents: row.unitPriceCents,
    originalQuantity: row.originalQuantity,
    quantity: row.quantity,
    lineTotalCents: row.lineTotalCents,
    unavailableReason: row.unavailableReason,
  };
}

export function mapOrder(row: OrderRow, items: OrderItemRow[]): OrderDto {
  return {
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
    items: items.map(mapOrderItem),
  };
}

export async function lockOrderForUpdate(
  tx: DbExecutor,
  orderId: string,
): Promise<OrderRow | null> {
  const rows = await tx
    .select()
    .from(order)
    .where(eq(order.id, orderId))
    .for("update")
    .limit(1);
  return rows[0] ?? null;
}

export async function loadOrderItems(
  tx: DbExecutor,
  orderId: string,
): Promise<OrderItemRow[]> {
  return tx
    .select()
    .from(orderItem)
    .where(eq(orderItem.orderId, orderId))
    .orderBy(asc(orderItem.productId));
}

export async function transitionOrderRow(
  tx: DbExecutor,
  current: OrderRow,
  toStatus: OrderStatus,
  actor: OrderActor,
  now: Date,
  options?: {
    patch?: Partial<typeof order.$inferInsert>;
    historyNote?: string | null;
    auditAction?: string;
    auditExtra?: Record<string, unknown>;
  },
): Promise<Result<OrderRow, OrderError>> {
  try {
    assertValidOrderTransition(current.status, toStatus, {
      fulfillmentType: current.fulfillmentType,
      paymentMode: current.paymentMode,
    });
  } catch (e) {
    if (e instanceof InvalidTransitionError) {
      return err({ code: "InvalidTransition", message: e.message });
    }
    throw e;
  }

  const [updated] = await tx
    .update(order)
    .set({
      ...options?.patch,
      status: toStatus,
      updatedAt: now,
    })
    .where(and(eq(order.id, current.id), eq(order.status, current.status)))
    .returning();

  if (!updated) {
    return err({
      code: "StaleTransition",
      message: "O status do pedido foi alterado por outra operação.",
    });
  }

  const meta = getOrderActorMeta(actor);
  await tx.insert(orderStatusHistory).values({
    orderId: current.id,
    fromStatus: current.status,
    toStatus,
    actorType: meta.actorType,
    actorId: meta.actorId,
    note: options?.historyNote ?? null,
    createdAt: now,
  });

  await recordAudit(tx, {
    actor: { id: meta.actorId, role: meta.auditRole },
    action: options?.auditAction ?? "order.status_changed",
    entityType: "order",
    entityId: current.id,
    unitId: current.unitId,
    payload: {
      fromStatus: current.status,
      toStatus,
      ...options?.auditExtra,
    },
  });

  return ok(updated);
}
