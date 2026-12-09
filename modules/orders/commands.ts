import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { cookies as nextCookies } from "next/headers";
import { ORDER_ACCESS_COOKIE_NAME } from "@/lib/auth-constants";
import { rateLimitIpKey } from "@/lib/client-ip";
import { decrypt, encrypt } from "@/lib/crypto";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { getEnv } from "@/lib/env";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import {
  getOrderAccessCookieSecret,
  upsertOrderAccessCookie,
} from "@/lib/signed-cookie";
import { systemClock, type Clock } from "@/lib/time";
import { buildAppUrl } from "@/lib/url";
import { getProductsForOrder } from "@/modules/catalog/queries";
import {
  confirmDeliverySlotBooking,
  reacquireDeliverySlotBooking,
  releaseDeliverySlotBooking,
  rescheduleDeliverySlotBooking,
  reserveDeliverySlot,
} from "@/modules/fulfillment/commands";
import { deliveryAddressSnapshotSchema } from "@/modules/fulfillment/dto";
import {
  quoteDelivery,
  type QuoteDeliveryDeps,
} from "@/modules/fulfillment/queries";
import {
  authorize,
  getStaffDisplayNames,
  listCustomerAddresses,
} from "@/modules/identity/queries";
import {
  adjustReservation,
  applyStockBatch,
  commitReservation,
  extendReservation,
  releaseReservation,
  reserve,
} from "@/modules/inventory/commands";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import type { JobQueue } from "@/modules/jobs/dto";
import {
  enqueueOrderEmail,
  enqueueOrderPush,
} from "@/modules/notifications/commands";
import { requestAutomaticOrderRefund } from "@/modules/payments/commands";
import {
  isOnlineCardAvailable,
  isOnlinePixAvailable,
} from "@/modules/payments/queries";
import { recordConsent } from "@/modules/privacy/commands";
import { getSetting } from "@/modules/settings/queries";
import {
  cancelOrderInputSchema,
  canTransitionFiscalStatus,
  createOrderInputSchema,
  formatCpf,
  getPreviousFiscalStatus,
  isReschedulableDeliveryStatus,
  markOrderEnteredInputSchema,
  markOrderInvoicedInputSchema,
  normalizeCpf,
  normalizeNfeAccessKey,
  optionalDeliveryNoteSchema,
  placeOrderInputSchema,
  PUBLIC_ORDER_ID_REGEX,
  recordDeliveryAttemptFailedInputSchema,
  recordStorePaymentInputSchema,
  rejectOrderInputSchema,
  rescheduleDeliveryInputSchema,
  revealOrderCpfInputSchema,
  revertOrderFiscalInputSchema,
  reviseOrderInputSchema,
  type CancelOrderInput,
  type CreateOrderInput,
  type MarkOrderEnteredInput,
  type MarkOrderInvoicedInput,
  type MarkReadyResult,
  type OrderAccessScope,
  type OrderDto,
  type OrderError,
  type OrderFiscalDto,
  type OrderItemDto,
  type OrderStatus,
  type OrderViewer,
  type PlaceOrderResultDto,
  type RecordDeliveryAttemptFailedInput,
  type RecordDeliveryAttemptFailedResult,
  type RecordStorePaymentInput,
  type RejectOrderInput,
  type RescheduleDeliveryInput,
  type RescheduleDeliveryResult,
  type RevealOrderCpfInput,
  type RevealedOrderCpfDto,
  type RevertOrderFiscalInput,
  type ReviseOrderInput,
} from "./dto";
import { emitOrderEvent } from "./events";
import {
  emailsForTransition,
  shouldEnqueueOrderPush,
  toWhatsAppNumber,
} from "./notifications";
import {
  authorizeStaffOrderAction,
  getOrderActorMeta,
  type OrderActor,
} from "./policies";
import { quoteCart, resolveCheckoutActor } from "./queries";
import {
  order,
  orderItem,
  orderRevision,
  orderStatusHistory,
  type OrderItemRow,
  type OrderRow,
} from "./schema";
import {
  assertValidOrderTransition,
  canTransition,
  InvalidTransitionError,
  isRevisableStatus,
} from "./state-machine";
import {
  mintAccessToken,
  revokeAccessTokens,
  VIEW_TOKEN_TTL_MS,
} from "./tokens";

/**
 * Reservation extension horizon when an order enters `PREPARING` or `PAID` (F3a-01 AC-16).
 * 90 days ensures `expireReservations` running 30 days later will never release an active
 * preparing/paid order reservation while still keeping a finite safety-net expiry.
 */
const PREPARING_RESERVATION_HOLD_MS = 90 * 24 * 60 * 60 * 1_000;

const OPEN_ORDER_STATUSES: readonly OrderStatus[] = [
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "CONFIRMED_PAY_AT_STORE",
  "PAID",
  "PREPARING",
  "READY",
  "OUT_FOR_DELIVERY",
];

class SlotReservationAbortError extends Error {
  constructor(readonly orderError: OrderError) {
    super(orderError.message);
    this.name = "SlotReservationAbortError";
  }
}

async function isAnyOnlinePaymentAvailable(deps: {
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
async function resolveLastOrderModifierName(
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

async function buildConflictError(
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

async function checkOptimisticLock(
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

function hashesMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function mapOrderItem(row: OrderItemRow): OrderItemDto {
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

function mapOrder(row: OrderRow, items: OrderItemRow[]): OrderDto {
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

async function lockOrderForUpdate(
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

async function loadOrderItems(
  tx: DbExecutor,
  orderId: string,
): Promise<OrderItemRow[]> {
  return tx
    .select()
    .from(orderItem)
    .where(eq(orderItem.orderId, orderId))
    .orderBy(asc(orderItem.productId));
}

async function transitionOrderRow(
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

/**
 * Creates a new order in `PENDING_CONFIRMATION` (no stock reservation yet, F3a-01).
 * Prices, names, EANs, and totals are ALWAYS loaded from the database inside the transaction.
 */
export async function createOrder(
  actor: OrderActor,
  rawInput: CreateOrderInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  if (actor.realm !== "system") {
    const authz = authorize(actor, "order.create");
    if (isErr(authz)) {
      return err({ code: "Forbidden", message: authz.error.message });
    }
  }

  const parsed = createOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados do pedido inválidos.",
    });
  }

  const input = parsed.data;

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  // F3d-03 AC-4 & AC-5: check delivery enabled first, then require online payment & delivery payload
  if (input.fulfillmentType === "delivery") {
    const deliveryEnabled = await getSetting("delivery.enabled", {
      unitId: input.unitId,
      fresh: true,
      db,
    });
    if (!deliveryEnabled) {
      return err({
        code: "FulfillmentUnavailable",
        message: "A entrega não está disponível para esta unidade no momento.",
      });
    }
    if (input.paymentMode !== "online") {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pedidos para entrega exigem pagamento online.",
      });
    }
    if (!input.delivery) {
      return err({
        code: "ValidationError",
        message: "Informe o endereço e a janela de entrega.",
      });
    }
  }

  if (input.paymentMode === "online") {
    const onlineAvailable = await isAnyOnlinePaymentAvailable({
      db,
      clock,
      env: deps?.env,
    });
    if (!onlineAvailable) {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pagamento online não está disponível no momento.",
      });
    }
  }

  const requestHash = computeOrderRequestHash(input);

  try {
    return await db.transaction(async (tx) => {
    // 1. Scoped idempotency check (F3a-01 AC-2, AC-14)
    const [existingByKey] = await tx
      .select()
      .from(order)
      .where(eq(order.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (existingByKey) {
      if (!hashesMatch(existingByKey.requestHash, requestHash)) {
        return err({
          code: "IdempotencyConflict",
          message:
            "Chave de idempotência já utilizada com dados diferentes.",
        });
      }
      const existingItems = await loadOrderItems(tx, existingByKey.id);
      return ok(mapOrder(existingByKey, existingItems));
    }

    // 2. Blocking settings read with `fresh: true` (AGENTS.md / F2-01 / F3a-01 / F3a-03)
    const [
      storeEnabled,
      checkoutEnabled,
      unitClosed,
      minAmountCents,
      maxItemsPerOrder,
      maxOpenPerCustomer,
    ] = await Promise.all([
      getSetting("store.enabled", { fresh: true, db: tx }),
      getSetting("checkout.enabled", {
        unitId: input.unitId,
        fresh: true,
        db: tx,
      }),
      getSetting("unit.temporarilyClosed", {
        unitId: input.unitId,
        fresh: true,
        db: tx,
      }),
      getSetting("orders.minAmountCents", {
        unitId: input.unitId,
        fresh: true,
        db: tx,
      }),
      getSetting("orders.maxItemsPerOrder", { fresh: true, db: tx }),
      getSetting("orders.maxOpenPerCustomer", { fresh: true, db: tx }),
    ]);

    if (!storeEnabled || !checkoutEnabled || unitClosed) {
      return err({
        code: "CheckoutDisabled",
        message: !storeEnabled
          ? "A loja online está temporariamente indisponível."
          : unitClosed
            ? "Esta unidade está fechada temporariamente e não está recebendo pedidos no momento."
            : "Esta unidade não está recebendo pedidos no momento.",
      });
    }

    // 3. Open-orders limit per customer / email (serialized per contact via advisory xact lock)
    const customerId = actor.realm === "customer" ? actor.id : null;
    const normalizedEmail = input.contact.email.trim().toLowerCase();
    const lockKey = customerId
      ? `order_open:customer:${customerId}`
      : `order_open:email:${normalizedEmail}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

    const [openCountRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(order)
      .where(
        and(
          customerId
            ? eq(order.customerId, customerId)
            : eq(order.contactEmail, normalizedEmail),
          inArray(order.status, [...OPEN_ORDER_STATUSES]),
        ),
      );
    if (Number(openCountRow?.count ?? 0) >= maxOpenPerCustomer) {
      return err({
        code: "ValidationError",
        message: "Limite de pedidos em aberto atingido.",
      });
    }

    // 4. Merge duplicate productIds and validate count
    const qtyByProduct = new Map<string, number>();
    for (const item of input.items) {
      qtyByProduct.set(
        item.productId,
        (qtyByProduct.get(item.productId) ?? 0) + item.quantity,
      );
    }

    const productIds = Array.from(qtyByProduct.keys()).sort();
    if (productIds.length > maxItemsPerOrder) {
      return err({
        code: "ValidationError",
        message: `Máximo de ${maxItemsPerOrder} itens distintos por pedido.`,
      });
    }

    // 5. Authoritative catalog lookup inside transaction (AGENTS.md Invariant 8)
    const productsMap = await getProductsForOrder(productIds, now, { db: tx });
    const availabilityMap = await getAvailabilityMap(input.unitId, productIds, {
      db: tx,
      clock,
    });

    const itemInserts: Array<Omit<typeof orderItem.$inferInsert, "orderId">> =
      [];
    let subtotalCents = 0;

    for (const productId of productIds) {
      const prod = productsMap.get(productId);
      const quantity = qtyByProduct.get(productId)!;

      if (!prod || prod.status !== "published" || !prod.categorySellable) {
        return err({
          code: "ValidationError",
          message: "Um ou mais produtos não estão disponíveis para venda.",
        });
      }
      if (quantity < 1 || quantity > prod.maxPerCart) {
        return err({
          code: "ValidationError",
          message: `Quantidade inválida para o produto selecionado (máximo ${prod.maxPerCart}).`,
        });
      }
      if (availabilityMap[productId] === "out") {
        return err({
          code: "InsufficientStock",
          message: "Um ou mais produtos estão sem estoque na unidade escolhida.",
        });
      }

      const lineTotalCents = prod.effectivePriceCents * quantity;
      subtotalCents += lineTotalCents;

      itemInserts.push({
        productId: prod.id,
        nameSnapshot: prod.name,
        eanSnapshot: prod.ean,
        trierCodeSnapshot: prod.trierCode,
        unitPriceCents: prod.effectivePriceCents,
        originalQuantity: quantity,
        quantity,
        lineTotalCents,
        unavailableReason: null,
      });
    }

    const discountCents = 0;
    const shippingCents =
      input.fulfillmentType === "delivery" && input.delivery
        ? input.delivery.shippingCents
        : 0;
    const totalCents = subtotalCents + shippingCents - discountCents;

    if (totalCents < minAmountCents) {
      return err({
        code: "ValidationError",
        message: "O valor total do pedido está abaixo do mínimo configurado.",
      });
    }

    // 6. Generate sequential display number (`SL-000001`) and 128-bit random `public_id`
    const seqRes = await tx.execute(
      sql`SELECT nextval('public.order_number_seq')::text AS seq`,
    );
    const seqNum = String(
      (seqRes.rows[0] as { seq?: string } | undefined)?.seq ?? "1",
    );
    const orderNumber = `SL-${seqNum.padStart(6, "0")}`;
    const publicId = generateOrderPublicId();

    // F3a-05 AC-2: encrypt optional CPF before persisting; never store or log in clear
    const invoiceCpfEnc = input.invoiceCpf
      ? encrypt(normalizeCpf(input.invoiceCpf), deps?.encryptionKey)
      : null;

    const [createdInitial] = await tx
      .insert(order)
      .values({
        number: orderNumber,
        publicId,
        unitId: input.unitId,
        customerId,
        contactName: input.contact.name.trim(),
        contactEmail: normalizedEmail,
        contactPhone: input.contact.phone.trim(),
        fulfillmentType: input.fulfillmentType,
        paymentMode: input.paymentMode,
        status: "PENDING_CONFIRMATION",
        fiscalStatus: "not_entered",
        subtotalCents,
        discountCents,
        shippingCents,
        totalCents,
        refundedCents: 0,
        customerNote: input.note?.trim() || null,
        deliveryAddress:
          input.fulfillmentType === "delivery" && input.delivery
            ? input.delivery.addressSnapshot
            : null,
        deliveryDistanceM:
          input.fulfillmentType === "delivery" && input.delivery
            ? input.delivery.distanceM
            : null,
        deliveryApprox:
          input.fulfillmentType === "delivery" && input.delivery
            ? input.delivery.approx
            : false,
        invoiceCpfEnc,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!createdInitial) {
      throw new Error("Failed to insert order");
    }

    let created = createdInitial;

    // F3d-03 AC-1 & AC-8: reserve delivery slot under pg_advisory_xact_lock in the SAME transaction
    if (input.fulfillmentType === "delivery" && input.delivery) {
      const slotRes = await reserveDeliverySlot(
        tx,
        {
          orderId: created.id,
          unitId: input.unitId,
          slotDate: input.delivery.slot.date,
          starts: input.delivery.slot.starts,
          ends: input.delivery.slot.ends,
        },
        { clock },
      );

      if (isErr(slotRes)) {
        const errorCode =
          slotRes.error.code === "DELIVERY_DISABLED"
            ? "FulfillmentUnavailable"
            : "SlotUnavailable";
        throw new SlotReservationAbortError({
          code: errorCode,
          message: slotRes.error.message,
        });
      }

      const [updatedWithSlot] = await tx
        .update(order)
        .set({
          deliverySlotStart: slotRes.value.startsAt,
          deliverySlotEnd: slotRes.value.endsAt,
        })
        .where(eq(order.id, created.id))
        .returning();

      if (updatedWithSlot) {
        created = updatedWithSlot;
      }
    }

    const insertedItems = await tx
      .insert(orderItem)
      .values(itemInserts.map((item) => ({ ...item, orderId: created.id })))
      .returning();

    const meta = getOrderActorMeta(actor);
    await tx.insert(orderStatusHistory).values({
      orderId: created.id,
      fromStatus: null,
      toStatus: "PENDING_CONFIRMATION",
      actorType: meta.actorType,
      actorId: meta.actorId,
      note: null,
      createdAt: now,
    });

    await emitOrderEvent(tx, {
      type: "order.created",
      orderId: created.id,
      payload: {
        unitId: created.unitId,
        fulfillmentType: created.fulfillmentType,
        paymentMode: created.paymentMode,
        totalCents: created.totalCents,
        itemCount: insertedItems.length,
      },
    });

    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.create",
      entityType: "order",
      entityId: created.id,
      unitId: created.unitId,
      payload: {
        fulfillmentType: created.fulfillmentType,
        paymentMode: created.paymentMode,
        totalCents: created.totalCents,
        itemCount: insertedItems.length,
      },
    });

    // F3a-02 AC-15: enqueue transactional emails inside the order transaction
    for (const template of emailsForTransition(null, "PENDING_CONFIRMATION")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: created.id, revision: 0 },
        deps?.jobQueue,
      );
    }

    // F3a-08: enqueue optional staff Web Push inside the same transaction (no PII in job payload)
    if (shouldEnqueueOrderPush(null, "PENDING_CONFIRMATION")) {
      await enqueueOrderPush(
        tx,
        { orderId: created.id, unitId: created.unitId },
        deps?.jobQueue,
      );
    }

    return ok(mapOrder(created, insertedItems));
    });
  } catch (error) {
    if (error instanceof SlotReservationAbortError) {
      return err(error.orderError);
    }
    throw error;
  }
}

/**
 * Confirms a `PENDING_CONFIRMATION` order, atomically reserving stock in `product_id` order (F3a-01 AC-4, AC-5).
 */
export async function confirmOrder(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.confirm_or_adjust",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, deps);
    if (isErr(lockCheck)) return lockCheck;

    const targetStatus: OrderStatus =
      current.paymentMode === "online"
        ? "AWAITING_PAYMENT"
        : "CONFIRMED_PAY_AT_STORE";

    if (
      !canTransition(current.status, targetStatus, {
        fulfillmentType: current.fulfillmentType,
        paymentMode: current.paymentMode,
      })
    ) {
      return buildConflictError(tx, current.id);
    }

    const items = await loadOrderItems(tx, current.id);
    const activeLines = items
      .filter((i) => i.quantity > 0)
      .map((i) => ({ productId: i.productId, qty: i.quantity }));

    const ttlMs =
      targetStatus === "AWAITING_PAYMENT"
        ? (await getSetting("orders.paymentLinkTtlMinutes", {
            unitId: current.unitId,
            fresh: true,
            db: tx,
          })) *
          60 *
          1_000
        : (await getSetting("orders.pickupHoldHours", {
            unitId: current.unitId,
            fresh: true,
            db: tx,
          })) *
          60 *
          60 *
          1_000;

    const expiresAt = new Date(now.getTime() + ttlMs);

    const reserved = await reserve(tx, {
      unitId: current.unitId,
      referenceType: "order",
      referenceId: current.id,
      lines: activeLines,
      expiresAt,
      now,
    });

    if (isErr(reserved)) {
      return err({
        code: "InsufficientStock",
        message: reserved.error.message,
        insufficientItems: reserved.error.insufficient,
      });
    }

    const transitioned = await transitionOrderRow(
      tx,
      current,
      targetStatus,
      actor,
      now,
      {
        patch: { confirmedAt: now, expiresAt },
        auditAction: "order.confirm",
        auditExtra: { totalCents: current.totalCents },
      },
    );
    if (isErr(transitioned)) return transitioned;

    // F3d-03 Decision e: confirmOrder maintains the slot booking (tentative -> confirmed)
    if (current.fulfillmentType === "delivery") {
      await confirmDeliverySlotBooking(tx, current.id, now);
    }

    await emitOrderEvent(tx, {
      type: "order.confirmed",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        toStatus: targetStatus,
        totalCents: current.totalCents,
        expiresAt: expiresAt.toISOString(),
      },
    });

    for (const template of emailsForTransition(current.status, targetStatus)) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    return ok(mapOrder(transitioned.value, items));
  });
}

/**
 * Rejects a `PENDING_CONFIRMATION` order with a mandatory reason code.
 */
export async function rejectOrder(
  actor: OrderActor,
  rawInput: RejectOrderInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const parsed = rejectOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Motivo inválido.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.confirm_or_adjust",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: input.expectedStatus ?? deps?.expectedStatus,
      expectedRevision: input.expectedRevision ?? deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    const historyNote = input.note
      ? `${input.reasonCode}: ${input.note}`
      : input.reasonCode;

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "REJECTED",
      actor,
      now,
      {
        patch: { cancelReason: input.reasonCode },
        historyNote,
        auditAction: "order.reject",
        auditExtra: { reasonCode: input.reasonCode },
      },
    );
    if (isErr(transitioned)) return transitioned;

    // F3d-03 AC-2: release delivery slot booking on rejection
    if (current.fulfillmentType === "delivery") {
      await releaseDeliverySlotBooking(tx, current.id, now);
    }

    await revokeAccessTokens(tx, current.id, undefined, now);

    await emitOrderEvent(tx, {
      type: "order.rejected",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        reasonCode: input.reasonCode,
      },
    });

    for (const template of emailsForTransition(current.status, "REJECTED")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(transitioned.value, items));
  });
}



/**
 * Reduces quantities on an existing order (`PENDING_CONFIRMATION` or `PREPARING` ONLY).
 * Never adds items, never increases quantity, and rejects zero-total results with `EmptyOrder` (AC-6, AC-18, AC-19).
 */
export async function reviseOrder(
  actor: OrderActor,
  rawInput: ReviseOrderInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const parsed = reviseOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados de revisão inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.confirm_or_adjust",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const expectedStatus = input.expectedStatus ?? deps?.expectedStatus;
    if (expectedStatus !== undefined && current.status !== expectedStatus) {
      return buildConflictError(tx, current.id);
    }

    // AC-18: revision allowed ONLY in PENDING_CONFIRMATION or PREPARING
    if (!isRevisableStatus(current.status)) {
      return err({
        code: "InvalidTransition",
        message: `Revisão não permitida no status ${current.status}.`,
      });
    }

    if (current.revision !== input.expectedRevision) {
      return buildConflictError(tx, current.id);
    }

    const items = await loadOrderItems(tx, current.id);
    const itemsById = new Map(items.map((i) => [i.id, i]));
    const nextQtyById = new Map(items.map((i) => [i.id, i.quantity]));

    let changed = false;
    for (const adj of input.adjustments) {
      const target = itemsById.get(adj.itemId);
      if (!target) {
        return err({
          code: "ValidationError",
          message: "Não é permitido adicionar novos itens na revisão.",
        });
      }
      if (adj.newQuantity > target.quantity) {
        return err({
          code: "ValidationError",
          message: "A revisão só pode reduzir quantidades.",
        });
      }
      if (adj.newQuantity < target.quantity) {
        changed = true;
        nextQtyById.set(adj.itemId, adj.newQuantity);
      }
    }

    if (!changed) {
      return err({
        code: "ValidationError",
        message: "Nenhuma quantidade foi reduzida.",
      });
    }

    let newSubtotalCents = 0;
    const beforeSnapshot: Record<string, { quantity: number; lineTotalCents: number }> = {};
    const afterSnapshot: Record<string, { quantity: number; lineTotalCents: number }> = {};

    for (const item of items) {
      const newQty = nextQtyById.get(item.id)!;
      const newLineTotal = item.unitPriceCents * newQty;
      newSubtotalCents += newLineTotal;

      beforeSnapshot[item.id] = {
        quantity: item.quantity,
        lineTotalCents: item.lineTotalCents,
      };
      afterSnapshot[item.id] = {
        quantity: newQty,
        lineTotalCents: newLineTotal,
      };
    }

    const newTotalCents =
      newSubtotalCents + current.shippingCents - current.discountCents;

    // AC-19: zero-total revision must use reject/cancel instead
    if (newSubtotalCents === 0 || newTotalCents <= 0) {
      return err({
        code: "EmptyOrder",
        message:
          "Não é possível zerar todos os itens. Recuse ou cancele o pedido.",
      });
    }

    // Respect SQL CHECK `order_refunded_le_total_chk` (`refunded_cents <= total_cents`)
    if (newTotalCents < current.refundedCents) {
      return err({
        code: "ValidationError",
        message:
          "O novo total não pode ser menor que o valor já reembolsado.",
      });
    }

    // If order is PREPARING, reduce active reservations via inventory ledger
    if (current.status === "PREPARING") {
      const newLines = items.map((i) => ({
        productId: i.productId,
        qty: nextQtyById.get(i.id)!,
      }));
      const adjRes = await adjustReservation(tx, {
        referenceType: "order",
        referenceId: current.id,
        lines: newLines,
        now,
      });
      if (isErr(adjRes)) {
        return err({
          code: "ValidationError",
          message: adjRes.error.message,
        });
      }
    }

    // Update items
    const updatedItems: OrderItemRow[] = [];
    for (const item of items) {
      const newQty = nextQtyById.get(item.id)!;
      if (newQty !== item.quantity) {
        const [uItem] = await tx
          .update(orderItem)
          .set({
            quantity: newQty,
            lineTotalCents: item.unitPriceCents * newQty,
            unavailableReason: input.reasonCode,
          })
          .where(eq(orderItem.id, item.id))
          .returning();
        updatedItems.push(uItem!);
      } else {
        updatedItems.push(item);
      }
    }

    const nextRevision = current.revision + 1;
    const [updatedOrder] = await tx
      .update(order)
      .set({
        subtotalCents: newSubtotalCents,
        totalCents: newTotalCents,
        revision: nextRevision,
        updatedAt: now,
      })
      .where(
        and(eq(order.id, current.id), eq(order.revision, current.revision)),
      )
      .returning();

    if (!updatedOrder) {
      return err({
        code: "StaleTransition",
        message: "O pedido foi modificado concorrentemente.",
      });
    }

    const meta = getOrderActorMeta(actor);
    const reasonText = input.note
      ? `${input.reasonCode}: ${input.note}`
      : input.reasonCode;

    await tx.insert(orderRevision).values({
      orderId: current.id,
      revisionNo: nextRevision,
      actorId: meta.actorId,
      reason: reasonText,
      before: beforeSnapshot,
      after: afterSnapshot,
      totalBeforeCents: current.totalCents,
      totalAfterCents: newTotalCents,
      createdAt: now,
    });

    const refundDeltaCents = current.paidAt
      ? current.totalCents - newTotalCents
      : 0;

    await emitOrderEvent(tx, {
      type: "order.revised",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        revision: nextRevision,
        reasonCode: input.reasonCode,
        totalBeforeCents: current.totalCents,
        totalAfterCents: newTotalCents,
        refundDeltaCents,
      },
    });

    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.revise",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        revision: nextRevision,
        reasonCode: input.reasonCode,
        totalBeforeCents: current.totalCents,
        totalAfterCents: newTotalCents,
        refundDeltaCents,
      },
    });

    await enqueueOrderEmail(
      tx,
      { template: "order.adjusted", orderId: current.id, revision: nextRevision },
      deps?.jobQueue,
    );

    // F3b-05 AC-6: automatic partial refund for paid online order reduced by revision
    if (
      current.paidAt !== null &&
      current.paymentMode === "online" &&
      refundDeltaCents > 0
    ) {
      await requestAutomaticOrderRefund(
        tx,
        {
          orderId: current.id,
          unitId: current.unitId,
          amountCents: refundDeltaCents,
          reason: "order_adjusted",
          idempotencyKey: `refund:revise:${current.id}:rev:${nextRevision}`,
        },
        { clock: deps?.clock, jobQueue: deps?.jobQueue },
      );
    }

    return ok(mapOrder(updatedOrder, updatedItems));
  });
}

/**
 * Transitions `CONFIRMED_PAY_AT_STORE` or `PAID` to `PREPARING` and extends active
 * stock reservations so expiry jobs never release an order being picked (F3a-01 AC-16).
 */
export async function startPreparing(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.update_fulfillment",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, deps);
    if (isErr(lockCheck)) return lockCheck;

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "PREPARING",
      actor,
      now,
      { auditAction: "order.start_preparing" },
    );
    if (isErr(transitioned)) return transitioned;

    // AC-16: extend active reservation so expireReservations will not release it
    await extendReservation(tx, {
      referenceType: "order",
      referenceId: current.id,
      expiresAt: new Date(now.getTime() + PREPARING_RESERVATION_HOLD_MS),
    });

    await emitOrderEvent(tx, {
      type: "order.status_changed",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromStatus: current.status,
        toStatus: "PREPARING",
      },
    });

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(transitioned.value, items));
  });
}



async function markFulfillmentCommitted(
  actor: OrderActor,
  orderId: string,
  targetStatus: "READY" | "OUT_FOR_DELIVERY",
  deps?: OrderCommandDeps & { dispatchNote?: string },
): Promise<Result<MarkReadyResult, OrderError>> {
  let cleanDispatchNote: string | undefined;
  if (deps?.dispatchNote !== undefined) {
    const parsedNote = optionalDeliveryNoteSchema.safeParse(deps.dispatchNote);
    if (!parsedNote.success) {
      return err({
        code: "ValidationError",
        message:
          parsedNote.error.issues[0]?.message ??
          "Observação de entrega inválida.",
      });
    }
    cleanDispatchNote = parsedNote.data;
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.update_fulfillment",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, deps);
    if (isErr(lockCheck)) return lockCheck;

    if (
      !canTransition(current.status, targetStatus, {
        fulfillmentType: current.fulfillmentType,
        paymentMode: current.paymentMode,
      })
    ) {
      return err({
        code: "InvalidTransition",
        message: `Não é possível mover pedido ${current.status} para ${targetStatus}.`,
      });
    }

    const meta = getOrderActorMeta(actor);
    const committed = await commitReservation(tx, {
      referenceType: "order",
      referenceId: current.id,
      actorId: meta.actorId,
      now,
    });
    if (isErr(committed)) {
      return err({
        code: "StaleTransition",
        message: committed.error.message,
      });
    }

    const hasShortfall = committed.value.shortfall.length > 0;
    const historyNote =
      targetStatus === "OUT_FOR_DELIVERY"
        ? (cleanDispatchNote ?? (hasShortfall ? "shortfall" : null))
        : hasShortfall
          ? "shortfall"
          : null;

    const transitioned = await transitionOrderRow(
      tx,
      current,
      targetStatus,
      actor,
      now,
      {
        patch: { readyAt: now },
        historyNote,
        auditAction:
          targetStatus === "READY"
            ? "order.mark_ready"
            : "order.mark_out_for_delivery",
        auditExtra:
          targetStatus === "OUT_FOR_DELIVERY"
            ? { hasShortfall, hasDispatchNote: Boolean(cleanDispatchNote) }
            : { hasShortfall },
      },
    );
    if (isErr(transitioned)) return transitioned;

    await emitOrderEvent(tx, {
      type: "order.status_changed",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromStatus: current.status,
        toStatus: targetStatus,
        hasShortfall,
      },
    });

    for (const template of emailsForTransition(current.status, targetStatus)) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    const items = await loadOrderItems(tx, current.id);
    return ok({
      order: mapOrder(transitioned.value, items),
      shortfall: committed.value.shortfall,
    });
  });
}

/**
 * Transitions `PREPARING -> READY` (pickup) and commits stock reservations (`ORDER_PICKED`).
 * Never fails due to insufficient on_hand; returns `shortfall` warning (F3a-01 AC-7, AC-17).
 */
export async function markReady(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<MarkReadyResult, OrderError>> {
  return markFulfillmentCommitted(actor, orderId, "READY", deps);
}

/**
 * Transitions `PREPARING -> OUT_FOR_DELIVERY` (delivery) and commits stock reservations.
 * Accepts an optional staff-only `dispatchNote` (≤ 100 chars, trimmed, no control chars; F3d-04 Decision b)
 * stored strictly in `order_status_history.note` (never in audit_log, domain_event, or customer e-mail).
 */
export async function markOutForDelivery(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps & { dispatchNote?: string },
): Promise<Result<MarkReadyResult, OrderError>> {
  return markFulfillmentCommitted(actor, orderId, "OUT_FOR_DELIVERY", deps);
}

/**
 * Records a failed delivery attempt on an `OUT_FOR_DELIVERY` delivery order (F3d-04 AC-3, Decision d).
 *
 * - Keeps `order.status === "OUT_FOR_DELIVERY"` (event, NOT a status transition).
 * - Stores the staff-only note in `order_status_history` (`OUT_FOR_DELIVERY -> OUT_FOR_DELIVERY`,
 *   excluded from the public tracking timeline).
 * - Writes PII-free `audit_log` (`order.delivery_attempt_failed`) and PII-free `domain_event`
 *   (`order.delivery_attempt_failed`) with the derived attempt count.
 * - Does NOT send any e-mail to the customer.
 */
export async function recordDeliveryAttemptFailed(
  actor: OrderActor,
  rawInput: RecordDeliveryAttemptFailedInput,
  deps?: OrderCommandDeps,
): Promise<Result<RecordDeliveryAttemptFailedResult, OrderError>> {
  const parsed = recordDeliveryAttemptFailedInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ??
        "Dados de tentativa de entrega inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.update_fulfillment",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: input.expectedStatus ?? deps?.expectedStatus,
      expectedRevision: input.expectedRevision ?? deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    if (
      current.fulfillmentType !== "delivery" ||
      current.status !== "OUT_FOR_DELIVERY"
    ) {
      return err({
        code: "InvalidTransition",
        message:
          "Tentativa de entrega não concluída só pode ser registrada em pedidos de entrega com status 'Saiu para entrega'.",
      });
    }

    const [countRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(orderStatusHistory)
      .where(
        and(
          eq(orderStatusHistory.orderId, current.id),
          eq(orderStatusHistory.fromStatus, "OUT_FOR_DELIVERY"),
          eq(orderStatusHistory.toStatus, "OUT_FOR_DELIVERY"),
        ),
      );
    const attemptCount = Number(countRow?.count ?? 0) + 1;

    const meta = getOrderActorMeta(actor);
    await tx.insert(orderStatusHistory).values({
      orderId: current.id,
      fromStatus: "OUT_FOR_DELIVERY",
      toStatus: "OUT_FOR_DELIVERY",
      actorType: meta.actorType,
      actorId: meta.actorId,
      note: input.note,
      createdAt: now,
    });

    await tx
      .update(order)
      .set({ updatedAt: now })
      .where(eq(order.id, current.id));

    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.delivery_attempt_failed",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        orderId: current.id,
        status: current.status,
        attemptCount,
      },
    });

    await emitOrderEvent(tx, {
      type: "order.delivery_attempt_failed",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        attemptCount,
      },
    });

    const items = await loadOrderItems(tx, current.id);
    return ok({
      order: mapOrder({ ...current, updatedAt: now }, items),
      attemptCount,
    });
  });
}

/**
 * Reschedules a delivery order to a new delivery slot in a single transaction (F3d-04 AC-2, Decision e).
 *
 * - Requires `order.update_fulfillment` (atendente+) on the order's unit (cross-unit -> `NotFound`).
 * - Allowed only for delivery orders in `RESCHEDULABLE_DELIVERY_STATUSES` (refuses `OUT_FOR_DELIVERY`
 *   and terminal/cancelled statuses).
 * - Delegates slot revalidation, deadlock-free dual advisory locking, and atomic swap to
 *   `rescheduleDeliverySlotBooking` in `modules/fulfillment/commands`.
 * - Records PII-free `audit_log` (`order.rescheduled`), emits `order.rescheduled` domain event,
 *   and enqueues idempotent `order.rescheduled` e-mail (never sent when slot didn't change).
 */
export async function rescheduleDelivery(
  actor: OrderActor,
  rawInput: RescheduleDeliveryInput,
  deps?: OrderCommandDeps,
): Promise<Result<RescheduleDeliveryResult, OrderError>> {
  const parsed = rescheduleDeliveryInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ??
        "Dados de reagendamento inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.update_fulfillment",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: input.expectedStatus ?? deps?.expectedStatus,
      expectedRevision: input.expectedRevision ?? deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    if (current.fulfillmentType !== "delivery") {
      return err({
        code: "ValidationError",
        message: "Apenas pedidos de entrega possuem janela para reagendamento.",
      });
    }

    if (!isReschedulableDeliveryStatus(current.status)) {
      return err({
        code: "InvalidTransition",
        message: `Não é possível reagendar a entrega quando o pedido está em "${current.status}".`,
      });
    }

    const slotRes = await rescheduleDeliverySlotBooking(tx, {
      orderId: current.id,
      unitId: current.unitId,
      slotDate: input.slot.date,
      starts: input.slot.starts,
      ends: input.slot.ends,
      now,
    });

    if (isErr(slotRes)) {
      return err({
        code:
          slotRes.error.code === "SAME_SLOT"
            ? "ValidationError"
            : "SlotUnavailable",
        message: slotRes.error.message,
      });
    }

    const previousSlotStart = current.deliverySlotStart
      ? current.deliverySlotStart.toISOString()
      : null;
    const previousSlotEnd = current.deliverySlotEnd
      ? current.deliverySlotEnd.toISOString()
      : null;
    const newSlotStart = slotRes.value.newSlot.startsAt;
    const newSlotEnd = slotRes.value.newSlot.endsAt;
    const nextRevision = current.revision + 1;

    const [updated] = await tx
      .update(order)
      .set({
        deliverySlotStart: newSlotStart,
        deliverySlotEnd: newSlotEnd,
        revision: nextRevision,
        updatedAt: now,
      })
      .where(eq(order.id, current.id))
      .returning();

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.rescheduled",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        orderId: current.id,
        revision: nextRevision,
        fromSlotStart: previousSlotStart,
        fromSlotEnd: previousSlotEnd,
        toSlotStart: newSlotStart.toISOString(),
        toSlotEnd: newSlotEnd.toISOString(),
      },
    });

    await emitOrderEvent(tx, {
      type: "order.rescheduled",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromSlotStart: previousSlotStart,
        fromSlotEnd: previousSlotEnd,
        toSlotStart: newSlotStart.toISOString(),
        toSlotEnd: newSlotEnd.toISOString(),
      },
    });

    const dedupeKey = `email:order.rescheduled:${current.id}:${nextRevision}`;
    await enqueueOrderEmail(
      tx,
      {
        template: "order.rescheduled",
        orderId: current.id,
        revision: nextRevision,
        dedupeKey,
      },
      deps?.jobQueue,
    );

    const items = await loadOrderItems(tx, current.id);
    return ok({
      order: mapOrder(updated!, items),
      previousSlotStart,
      previousSlotEnd,
      newSlotStart: newSlotStart.toISOString(),
      newSlotEnd: newSlotEnd.toISOString(),
    });
  });
}

/**
 * Records in-store payment for a `pay_at_store` order (required before `completeOrder`, AC-9).
 */
export async function recordStorePayment(
  actor: OrderActor,
  rawInput: RecordStorePaymentInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const parsed = recordStorePaymentInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados de recebimento inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_store_payment",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: input.expectedStatus ?? deps?.expectedStatus,
      expectedRevision: input.expectedRevision ?? deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    if (current.paymentMode !== "pay_at_store") {
      return err({
        code: "ValidationError",
        message: "Recebimento em loja só se aplica a pedidos pay_at_store.",
      });
    }

    if (input.amountCents < current.totalCents) {
      return err({
        code: "ValidationError",
        message: "Valor recebido não pode ser menor que o total do pedido.",
      });
    }

    const [updated] = await tx
      .update(order)
      .set({
        storePaymentMethod: input.method,
        storePaymentAmountCents: input.amountCents,
        storePaymentRecordedAt: now,
        updatedAt: now,
      })
      .where(eq(order.id, current.id))
      .returning();

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.record_store_payment",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        method: input.method,
        amountCents: input.amountCents,
      },
    });

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(updated!, items));
  });
}

/**
 * Transitions `READY` or `OUT_FOR_DELIVERY` to `COMPLETED`.
 * Fails with `PaymentRequired` if `paymentMode === 'pay_at_store'` without recorded store payment (AC-9).
 */
export async function completeOrder(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.update_fulfillment",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, deps);
    if (isErr(lockCheck)) return lockCheck;

    if (
      current.paymentMode === "pay_at_store" &&
      !current.storePaymentRecordedAt
    ) {
      return err({
        code: "PaymentRequired",
        message:
          "Registre o recebimento na loja antes de concluir o pedido.",
      });
    }

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "COMPLETED",
      actor,
      now,
      {
        patch: { completedAt: now },
        auditAction: "order.complete",
      },
    );
    if (isErr(transitioned)) return transitioned;

    await emitOrderEvent(tx, {
      type: "order.status_changed",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromStatus: current.status,
        toStatus: "COMPLETED",
      },
    });

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(transitioned.value, items));
  });
}



/**
 * Cancels an order.
 * - Customer can only cancel their own order while in `PENDING_CONFIRMATION`.
 * - Cancelling a paid order (`PAID` or `paidAt !== null`) requires `order.cancel_paid` (manager/admin, AC-10).
 * - Before `READY`/`OUT_FOR_DELIVERY`: releases active stock reservations.
 * - In `READY`/`OUT_FOR_DELIVERY` with `returnStock = true`: restores stock via `applyStockBatch` (`ORDER_RETURNED`, AC-8).
 */
export async function cancelOrder(
  actor: OrderActor,
  rawInput: CancelOrderInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const parsed = cancelOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Dados de cancelamento inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    if (actor.realm === "customer") {
      if (current.customerId !== actor.id) {
        return err({ code: "NotFound", message: "Pedido não encontrado." });
      }
      if (current.status !== "PENDING_CONFIRMATION") {
        return err({
          code: "Forbidden",
          message:
            "O cliente só pode cancelar o pedido enquanto aguarda confirmação.",
        });
      }
    } else if (actor.realm === "staff") {
      const requiresCancelPaid =
        current.status === "PAID" ||
        current.paidAt !== null ||
        current.status === "PREPARING";
      const action = requiresCancelPaid
        ? "order.cancel_paid"
        : "order.confirm_or_adjust";
      const authz = authorizeStaffOrderAction(actor, action, current.unitId);
      if (isErr(authz)) return authz;
    } else if (actor.realm !== "system") {
      return err({ code: "Forbidden", message: "Ação não permitida." });
    }

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: input.expectedStatus ?? deps?.expectedStatus,
      expectedRevision: input.expectedRevision ?? deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    const wasCommitted =
      current.status === "READY" || current.status === "OUT_FOR_DELIVERY";
    const shouldReturnStock = wasCommitted && input.returnStock === true;

    const historyNote = input.note
      ? `${input.reasonCode}: ${input.note}`
      : input.reasonCode;

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "CANCELLED",
      actor,
      now,
      {
        patch: { cancelledAt: now, cancelReason: input.reasonCode },
        historyNote,
        auditAction: "order.cancel",
        auditExtra: {
          reasonCode: input.reasonCode,
          returnStock: shouldReturnStock,
        },
      },
    );
    if (isErr(transitioned)) return transitioned;

    const items = await loadOrderItems(tx, current.id);

    if (!wasCommitted) {
      await releaseReservation(tx, {
        referenceType: "order",
        referenceId: current.id,
        now,
      });
    } else if (shouldReturnStock) {
      const meta = getOrderActorMeta(actor);
      const returnInputs = items
        .filter((i) => i.quantity > 0)
        .map((i) => ({
          unitId: current.unitId,
          productId: i.productId,
          delta: i.quantity,
          reason: "ORDER_RETURNED" as const,
          referenceType: "order",
          referenceId: current.id,
          actorId: meta.actorId,
          note: input.reasonCode,
          now,
        }));
      if (returnInputs.length > 0) {
        const applied = await applyStockBatch(tx, returnInputs);
        if (isErr(applied)) {
          return err({
            code: "ValidationError",
            message: applied.error.message,
          });
        }
      }
    }

    // F3d-03 AC-2: release delivery slot booking on cancellation
    if (current.fulfillmentType === "delivery") {
      await releaseDeliverySlotBooking(tx, current.id, now);
    }

    await revokeAccessTokens(tx, current.id, undefined, now);

    await emitOrderEvent(tx, {
      type: "order.cancelled",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromStatus: current.status,
        reasonCode: input.reasonCode,
        returnStock: shouldReturnStock,
      },
    });

    for (const template of emailsForTransition(current.status, "CANCELLED")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    // F3b-05 AC-5: automatic full refund when cancelling a paid online order
    if (current.paidAt !== null && current.paymentMode === "online") {
      await requestAutomaticOrderRefund(
        tx,
        {
          orderId: current.id,
          unitId: current.unitId,
          reason: "order_cancelled",
          idempotencyKey: `refund:cancel:${current.id}`,
        },
        { clock: deps?.clock, jobQueue: deps?.jobQueue },
      );
    }

    return ok(mapOrder(transitioned.value, items));
  });
}

/**
 * Idempotently expires an order (`PENDING_CONFIRMATION`, `AWAITING_PAYMENT`, `CONFIRMED_PAY_AT_STORE`)
 * and releases any active stock reservation (F3a-01 AC-12).
 */
export async function expireOrder(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    if (actor.realm !== "system") {
      const authz = authorizeStaffOrderAction(
        actor,
        "order.confirm_or_adjust",
        current.unitId,
      );
      if (isErr(authz)) return authz;
    }

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: deps?.expectedStatus,
      expectedRevision: deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    const items = await loadOrderItems(tx, current.id);

    // AC-12: idempotent when already EXPIRED
    if (current.status === "EXPIRED") {
      return ok(mapOrder(current, items));
    }

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "EXPIRED",
      actor,
      now,
      { auditAction: "order.expire" },
    );
    if (isErr(transitioned)) return transitioned;

    await releaseReservation(tx, {
      referenceType: "order",
      referenceId: current.id,
      now,
    });

    // F3d-03 AC-2: release delivery slot booking on expiration
    if (current.fulfillmentType === "delivery") {
      await releaseDeliverySlotBooking(tx, current.id, now);
    }

    await revokeAccessTokens(tx, current.id, undefined, now);

    await emitOrderEvent(tx, {
      type: "order.expired",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromStatus: current.status,
      },
    });

    for (const template of emailsForTransition(current.status, "EXPIRED")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    return ok(mapOrder(transitioned.value, items));
  });
}

/**
 * Reopens an `EXPIRED` order back to `PENDING_CONFIRMATION` (manager/admin only).
 */
export async function reopenOrder(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.reopen_expired",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const lockCheck = await checkOptimisticLock(tx, current, deps);
    if (isErr(lockCheck)) return lockCheck;

    // F3d-03 Decision e / AC-2: reopening an EXPIRED delivery order revalidates slot capacity & time
    if (current.fulfillmentType === "delivery") {
      const reacquired = await reacquireDeliverySlotBooking(tx, {
        orderId: current.id,
        unitId: current.unitId,
        now,
      });
      if (isErr(reacquired)) {
        return err({
          code:
            reacquired.error.code === "DELIVERY_DISABLED"
              ? "FulfillmentUnavailable"
              : "SlotUnavailable",
          message: reacquired.error.message,
        });
      }
    }

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "PENDING_CONFIRMATION",
      actor,
      now,
      {
        patch: { expiresAt: null },
        auditAction: "order.reopen",
      },
    );
    if (isErr(transitioned)) return transitioned;

    await emitOrderEvent(tx, {
      type: "order.status_changed",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromStatus: current.status,
        toStatus: "PENDING_CONFIRMATION",
      },
    });

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(transitioned.value, items));
  });
}



/**
 * Marks an `AWAITING_PAYMENT` order as `PAID` (called by payments module in 3b)
 * and extends its stock reservation (F3a-01).
 */
export async function markPaid(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    if (actor.realm !== "system") {
      const authz = authorizeStaffOrderAction(
        actor,
        "order.confirm_or_adjust",
        current.unitId,
      );
      if (isErr(authz)) return authz;
    }

    // F3b-01: idempotent when already PAID (e.g. duplicate webhook/job delivery)
    if (
      current.status === "PAID" &&
      (!deps?.expectedStatus ||
        deps.expectedStatus === "AWAITING_PAYMENT" ||
        deps.expectedStatus === "PAID")
    ) {
      const items = await loadOrderItems(tx, current.id);
      return ok(mapOrder(current, items));
    }

    const lockCheck = await checkOptimisticLock(tx, current, {
      expectedStatus: deps?.expectedStatus,
      expectedRevision: deps?.expectedRevision,
    });
    if (isErr(lockCheck)) return lockCheck;

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "PAID",
      actor,
      now,
      {
        patch: { paidAt: now },
        auditAction: "order.paid",
        auditExtra: { totalCents: current.totalCents },
      },
    );
    if (isErr(transitioned)) return transitioned;

    await extendReservation(tx, {
      referenceType: "order",
      referenceId: current.id,
      expiresAt: new Date(now.getTime() + PREPARING_RESERVATION_HOLD_MS),
    });

    await emitOrderEvent(tx, {
      type: "order.paid",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        totalCents: current.totalCents,
      },
    });

    for (const template of emailsForTransition(current.status, "PAID")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(transitioned.value, items));
  });
}

/**
 * Records a completed refund against an order (called exclusively by `modules/payments`
 * when `payments.process_refund` confirms completion, F3b-05 AC-3, AC-5, AC-6).
 * - Always respects SQL CHECK `order_refunded_le_total_chk` (`refunded_cents <= total_cents`).
 * - Transitions `CANCELLED -> REFUNDED` ONLY when the order is `CANCELLED` and the full paid
 *   amount has been refunded (no `order.refund_done` email here; sent once by `process_refund`).
 * - For non-cancelled orders (e.g. post-adjustment partial refund), updates `refunded_cents`
 *   without changing the order status.
 */
export async function recordOrderRefund(
  actor: OrderActor,
  input: {
    orderId: string;
    amountCents: number;
    isFullOrderRefund: boolean;
  },
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  if (actor.realm !== "system") {
    return err({
      code: "Forbidden",
      message: "Ação restrita ao sistema de pagamentos.",
    });
  }

  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    return err({
      code: "ValidationError",
      message: "Valor de reembolso inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const nextRefundedCents = Math.min(
      current.refundedCents + input.amountCents,
      current.totalCents,
    );

    if (current.status === "CANCELLED" && input.isFullOrderRefund) {
      const transitioned = await transitionOrderRow(
        tx,
        current,
        "REFUNDED",
        actor,
        now,
        {
          patch: { refundedCents: current.totalCents },
          auditAction: "order.refunded",
          auditExtra: {
            amountCents: input.amountCents,
            refundedCents: current.totalCents,
          },
        },
      );
      if (isErr(transitioned)) return transitioned;

      await emitOrderEvent(tx, {
        type: "order.refunded",
        orderId: current.id,
        payload: {
          unitId: current.unitId,
          refundedCents: current.totalCents,
          totalCents: current.totalCents,
        },
      });

      const items = await loadOrderItems(tx, current.id);
      return ok(mapOrder(transitioned.value, items));
    }

    const [updated] = await tx
      .update(order)
      .set({
        refundedCents: nextRefundedCents,
        updatedAt: now,
      })
      .where(eq(order.id, current.id))
      .returning();

    if (!updated) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.refund_recorded",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        amountCents: input.amountCents,
        refundedCents: nextRefundedCents,
        totalCents: current.totalCents,
      },
    });

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(updated, items));
  });
}

/**
 * Cancels an order initiated by a viewer (token cookie with `view` scope or authenticated customer owner).
 * Strictly allowed ONLY in `PENDING_CONFIRMATION` (F3a-02 AC-8).
 */
export async function cancelOrderByViewer(
  viewer: OrderViewer,
  publicId: string,
  deps?: OrderCommandDeps,
): Promise<Result<OrderDto, OrderError>> {
  if (
    !PUBLIC_ORDER_ID_REGEX.test(publicId) ||
    viewer.publicId !== publicId ||
    !viewer.scopes.includes("view")
  ) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const rl = await consume(
    `order:viewer_cancel:${viewer.orderId}`,
    { limit: 5, windowSeconds: 600 },
    { db, clock },
  );
  if (!rl.allowed) {
    return err({
      code: "RateLimited",
      message: "Muitas tentativas. Tente novamente em instantes.",
    });
  }

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, viewer.orderId);
    if (!current || current.publicId !== publicId) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    if (current.status !== "PENDING_CONFIRMATION") {
      return err({
        code: "InvalidTransition",
        message:
          "Este pedido não pode mais ser cancelado diretamente. Fale com a unidade.",
      });
    }

    const actor: OrderActor =
      viewer.via === "customer" && current.customerId
        ? {
            realm: "customer",
            id: current.customerId,
            name: current.contactName,
            email: current.contactEmail,
            emailVerified: true,
          }
        : { realm: "anon" };

    const transitioned = await transitionOrderRow(
      tx,
      current,
      "CANCELLED",
      actor,
      now,
      {
        patch: { cancelledAt: now, cancelReason: "customer_request" },
        historyNote: "customer_request",
        auditAction: "order.cancel_by_viewer",
        auditExtra: { via: viewer.via, reasonCode: "customer_request" },
      },
    );
    if (isErr(transitioned)) return transitioned;

    // F3d-03 AC-2: release delivery slot booking on viewer cancellation
    if (current.fulfillmentType === "delivery") {
      await releaseDeliverySlotBooking(tx, current.id, now);
    }

    await revokeAccessTokens(tx, current.id, undefined, now);

    await emitOrderEvent(tx, {
      type: "order.cancelled",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromStatus: current.status,
        reasonCode: "customer_request",
        returnStock: false,
      },
    });

    for (const template of emailsForTransition(current.status, "CANCELLED")) {
      await enqueueOrderEmail(
        tx,
        { template, orderId: current.id, revision: current.revision },
        deps?.jobQueue,
      );
    }

    const items = await loadOrderItems(tx, current.id);
    return ok(mapOrder(transitioned.value, items));
  });
}

/**
 * Generates a `https://wa.me/<55...>?text=...` share link with a freshly minted
 * access token (`label: "whatsapp"`), order number, and link — NO item names (F3a-02 AC-14).
 * Rate limited to 1 link/min per order; audits `payment_link.minted` without token or phone.
 */
export async function buildWhatsAppShareLink(
  actor: OrderActor,
  orderId: string,
  scope: OrderAccessScope = "view",
  deps?: OrderCommandDeps,
): Promise<Result<{ url: string; expiresAt: string }, OrderError>> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.resend_payment_link",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    const rl = await consume(
      `order:whatsapp_link:${current.id}`,
      { limit: 1, windowSeconds: 60 },
      { db: tx, clock },
    );
    if (!rl.allowed) {
      return err({
        code: "RateLimited",
        message: "Aguarde 1 minuto antes de gerar outro link para este pedido.",
      });
    }

    const phoneRes = toWhatsAppNumber(current.contactPhone);
    if (isErr(phoneRes)) {
      return err({
        code: "ValidationError",
        message: phoneRes.error.message,
      });
    }

    const now = clock.now();
    if (scope === "pay") {
      if (
        current.status !== "AWAITING_PAYMENT" ||
        !current.expiresAt ||
        current.expiresAt <= now
      ) {
        return err({
          code: "InvalidTransition",
          message:
            "O link de pagamento só pode ser enviado enquanto o pedido aguarda pagamento dentro do prazo.",
        });
      }
    }

    const scopes: OrderAccessScope[] =
      scope === "pay" ? ["view", "pay"] : ["view"];
    const defaultPayTtlMs =
      scope === "pay"
        ? (await getSetting("orders.paymentLinkTtlMinutes", {
            unitId: current.unitId,
            fresh: true,
            db: tx,
          })) *
          60 *
          1_000
        : VIEW_TOKEN_TTL_MS;
    const ttlMs =
      scope === "pay" && current.expiresAt
        ? Math.min(
            defaultPayTtlMs,
            Math.max(60_000, current.expiresAt.getTime() - now.getTime()),
          )
        : defaultPayTtlMs;

    const minted = await mintAccessToken(tx, current.id, {
      scopes,
      ttlMs,
      label: "whatsapp",
      clock,
    });

    const accessUrl = buildAppUrl(`/acesso/${minted.rawToken}`, {
      baseUrl: deps?.baseUrl,
    });
    const text =
      scope === "pay"
        ? `Olá! Seu pedido ${current.number} da Santa Luzia Farmácias foi confirmado. Acesse o link para pagar com Pix: ${accessUrl}`
        : `Olá! Acompanhe seu pedido ${current.number} da Santa Luzia Farmácias: ${accessUrl}`;
    const waUrl = `https://wa.me/${phoneRes.value}?text=${encodeURIComponent(text)}`;

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "payment_link.minted",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        channel: "whatsapp",
        scope,
        orderId: current.id,
      },
    });

    return ok({
      url: waUrl,
      expiresAt: minted.expiresAt.toISOString(),
    });
  });
}

/**
 * Re-enqueues the `order.payment_link` e-mail for an `AWAITING_PAYMENT` order (F3b-02 AC-9).
 * - Requires `order.resend_payment_link` on the order's unit (cross-unit returns `NotFound`).
 * - Rate limited to 1/min per order.
 * - The send-time e-mail handler mints a fresh `pay`+`view` token and revokes prior unused
 *   `email:order.payment_link` tokens (ADR-010).
 */
export async function resendPaymentLinkEmail(
  actor: OrderActor,
  orderId: string,
  deps?: OrderCommandDeps,
): Promise<Result<{ queued: true }, OrderError>> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.resend_payment_link",
      current.unitId,
    );
    if (isErr(authz)) return authz;

    if (
      current.status !== "AWAITING_PAYMENT" ||
      !current.expiresAt ||
      current.expiresAt <= now
    ) {
      return err({
        code: "InvalidTransition",
        message:
          "O link de pagamento só pode ser reenviado enquanto o pedido aguarda pagamento dentro do prazo.",
      });
    }

    const rl = await consume(
      `order:resend_payment_link:${current.id}`,
      { limit: 1, windowSeconds: 60 },
      { db: tx, clock },
    );
    if (!rl.allowed) {
      return err({
        code: "RateLimited",
        message:
          "Aguarde 1 minuto antes de reenviar o link de pagamento para este pedido.",
      });
    }

    const resendBucket = Math.floor(now.getTime() / 1_000);
    await enqueueOrderEmail(
      tx,
      {
        template: "order.payment_link",
        orderId: current.id,
        revision: current.revision,
        dedupeKey: `email:order.payment_link:${current.id}:resend:${resendBucket}`,
      },
      deps?.jobQueue,
    );

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "payment_link.resent",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        channel: "email",
        orderId: current.id,
      },
    });

    return ok({ queued: true as const });
  });
}

export interface PlaceOrderDeps extends OrderCommandDeps {
  actor?: OrderActor;
  env?: Record<string, string | undefined>;
  /**
   * Optional client IP for enforcing the 5/10 min IP rate limit when `placeOrder`
   * is called directly (e.g. integration tests). When invoked via `withPublicAction`,
   * the wrapper enforces the IP rate limit before calling `placeOrder`.
   */
  clientIp?: string;
  cookieSecret?: string;
  /** Optional test hook to capture the signed `sl_oa` cookie value outside Next.js request context. */
  onSetAccessCookie?: (signedCookieValue: string) => void;
  /** Optional fulfillment provider overrides (tests only). */
  fulfillmentProviders?: QuoteDeliveryDeps["providers"];
  /** Optional fulfillment quota overrides (tests only). */
  fulfillmentQuotaConfig?: QuoteDeliveryDeps["quotaConfig"];
}

const CHECKOUT_IP_RATE_LIMIT = {
  limit: 5,
  windowSeconds: 600, // 10 minutes (F3a-03 AC-5)
} as const;

const CHECKOUT_EMAIL_RATE_LIMIT = {
  limit: 10,
  windowSeconds: 86_400, // 24 hours (F3a-03)
} as const;

const VIEW_COOKIE_TTL_S = 7 * 24 * 60 * 60; // 7 days (matches /acesso/[token])

function hashEmailForRateLimit(email: string): string {
  return createHash("sha256")
    .update(email.trim().toLowerCase(), "utf8")
    .digest("hex")
    .slice(0, 24);
}

/**
 * Checkout orchestrator (F3a-03):
 * Zod validation -> rate limiting -> honeypot -> server-side requoting -> `createOrder`
 * -> versioned consent -> `view` access token & signed `sl_oa` cookie.
 *
 * Never duplicates `maxOpenPerCustomer` lock or `requestHash` logic (owned by `createOrder`).
 * Never reserves inventory (ADR-011). Never logs PII or customer notes (AC-9).
 */
export async function placeOrder(
  rawInput: unknown,
  deps?: PlaceOrderDeps,
): Promise<Result<PlaceOrderResultDto, OrderError>> {
  const parsed = placeOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ??
        "Verifique os dados informados no checkout.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  // 1. Rate limiting (IP 5/10 min if provided directly + Email 10/day always)
  if (deps?.clientIp) {
    const ipRl = await consume(
      `checkout_ip:${rateLimitIpKey(deps.clientIp)}`,
      CHECKOUT_IP_RATE_LIMIT,
      { db, clock },
    );
    if (!ipRl.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((ipRl.resetAt.getTime() - now.getTime()) / 1_000),
      );
      return err({
        code: "RateLimited",
        message:
          "Muitas tentativas de envio de pedido. Aguarde alguns minutos e tente novamente.",
        retryAfterSeconds,
      });
    }
  }

  const emailRl = await consume(
    `checkout_email:${hashEmailForRateLimit(input.contact.email)}`,
    CHECKOUT_EMAIL_RATE_LIMIT,
    { db, clock },
  );
  if (!emailRl.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((emailRl.resetAt.getTime() - now.getTime()) / 1_000),
    );
    return err({
      code: "RateLimited",
      message:
        "Limite diário de pedidos para este e-mail atingido. Tente novamente amanhã.",
      retryAfterSeconds,
    });
  }

  // 2. Honeypot check (AC-7: reject silently with generic message, no clue to bots)
  if (input.website && input.website.trim().length > 0) {
    return err({
      code: "ValidationError",
      message: "Não foi possível concluir seu pedido. Tente novamente.",
    });
  }

  // 3. Fulfillment & payment mode guards (F3d-03 AC-5)
  if (input.fulfillmentType === "delivery") {
    if (input.paymentMode !== "online") {
      return err({
        code: "PaymentMethodUnavailable",
        message: "Pedidos para entrega exigem pagamento online.",
      });
    }
    if (!input.delivery) {
      return err({
        code: "ValidationError",
        message: "Informe o endereço e a janela de entrega.",
      });
    }
  }
  if (input.paymentMode === "online") {
    const onlineAvailable = await isAnyOnlinePaymentAvailable({
      db,
      clock,
      env: deps?.env,
    });
    if (!onlineAvailable) {
      return err({
        code: "PaymentMethodUnavailable",
        message: "O pagamento online não está disponível no momento.",
      });
    }
  }

  // 4. Server-side requote (AC-1, AC-3, AC-6)
  const quoted = await quoteCart(
    {
      unitSlug: input.unitSlug,
      items: input.items.map((i) => ({ productId: i.productId, qty: i.qty })),
    },
    { db, clock },
  );
  if (isErr(quoted)) {
    return quoted;
  }

  const quote = quoted.value;
  if (
    !quote.unit.storeEnabled ||
    !quote.unit.checkoutEnabled ||
    quote.unit.temporarilyClosed
  ) {
    return err({
      code: "CheckoutDisabled",
      message: !quote.unit.storeEnabled
        ? "A loja online está temporariamente indisponível."
        : quote.unit.temporarilyClosed
          ? "Esta unidade está fechada temporariamente e não está recebendo pedidos no momento."
          : "Os pedidos online estão temporariamente desativados nesta unidade.",
    });
  }

  const blockingItemWarning = quote.warnings.find(
    (w) =>
      w.blocking &&
      (w.code === "PRODUCT_REMOVED" ||
        w.code === "OUT_OF_STOCK" ||
        w.code === "MAX_QTY_EXCEEDED"),
  );
  if (blockingItemWarning) {
    return err({
      code: "CartChanged",
      message: blockingItemWarning.message,
    });
  }

  const blockingOrderWarning = quote.warnings.find((w) => w.blocking);
  if (blockingOrderWarning) {
    return err({
      code: "ValidationError",
      message: blockingOrderWarning.message,
    });
  }

  // 5. Resolve actor (CustomerActor | ANON_ACTOR), requote delivery on server (F3d-03), and delegate to `createOrder`
  const actor = deps?.actor ?? (await resolveCheckoutActor({ db }));

  let deliveryForCreate: CreateOrderInput["delivery"] = undefined;

  if (input.fulfillmentType === "delivery" && input.delivery) {
    let cep: string;
    let streetHint: string | undefined;
    let number: string;
    let complement: string | null = null;
    let reference: string | null = null;

    if (input.delivery.savedAddressId) {
      // AC-7: savedAddressId is strictly scoped to the authenticated session customer
      if (actor.realm !== "customer") {
        return err({
          code: "NotFound",
          message: "Endereço não encontrado.",
        });
      }
      const addrListRes = await listCustomerAddresses(actor, actor.id, { db });
      if (isErr(addrListRes)) {
        return err({
          code: "NotFound",
          message: "Endereço não encontrado.",
        });
      }
      const saved = addrListRes.value.find(
        (a) => a.id === input.delivery!.savedAddressId,
      );
      if (!saved) {
        return err({
          code: "NotFound",
          message: "Endereço não encontrado.",
        });
      }
      cep = saved.cep;
      streetHint = saved.street || undefined;
      number = saved.number;
      complement = saved.complement ?? null;
      reference = saved.reference ?? null;
    } else if (input.delivery.address) {
      cep = input.delivery.address.cep;
      number = input.delivery.address.number;
      complement = input.delivery.address.complement ?? null;
      reference = input.delivery.address.reference ?? null;
    } else {
      return err({
        code: "ValidationError",
        message: "Selecione um endereço salvo ou informe o CEP e número.",
      });
    }

    // AC-3, AC-4: ALWAYS requote on server, ignoring any client-supplied fee/distance/approx
    const deliveryQuote = await quoteDelivery(
      {
        unitId: quote.unit.unitId,
        cep,
        street: streetHint,
        number,
        subtotalCents: quote.subtotalCents,
      },
      {
        db,
        clock,
        providers: deps?.fulfillmentProviders,
        quotaConfig: deps?.fulfillmentQuotaConfig,
      },
    );

    if (!deliveryQuote.eligible) {
      return err({
        code: "FulfillmentUnavailable",
        message: deliveryQuote.message,
      });
    }

    const snapshotParsed = deliveryAddressSnapshotSchema.safeParse({
      v: 1,
      cep: deliveryQuote.resolvedAddress.cep,
      street: deliveryQuote.resolvedAddress.street,
      number,
      complement,
      neighborhood: deliveryQuote.resolvedAddress.neighborhood,
      city: deliveryQuote.resolvedAddress.city,
      state: deliveryQuote.resolvedAddress.state.toUpperCase(),
      ibgeCode: deliveryQuote.resolvedAddress.ibgeCode,
      reference,
    });

    if (!snapshotParsed.success) {
      return err({
        code: "ValidationError",
        message: "Não foi possível validar o endereço de entrega informado.",
      });
    }

    deliveryForCreate = {
      addressSnapshot: snapshotParsed.data,
      distanceM: deliveryQuote.distanceM,
      shippingCents: deliveryQuote.feeCents,
      approx: deliveryQuote.approx,
      slot: input.delivery.slot,
      ...(input.delivery.savedAddressId
        ? { savedAddressId: input.delivery.savedAddressId }
        : {}),
    };
  }

  const [preExisting] = await db
    .select({ id: order.id })
    .from(order)
    .where(eq(order.idempotencyKey, input.idempotencyKey))
    .limit(1);

  const created = await createOrder(
    actor,
    {
      unitId: quote.unit.unitId,
      fulfillmentType: input.fulfillmentType,
      paymentMode: input.paymentMode,
      contact: {
        name: input.contact.name,
        email: input.contact.email,
        phone: input.contact.phone,
      },
      note: input.note,
      invoiceCpf: input.invoiceCpf,
      items: quote.lines.map((line) => ({
        productId: line.productId,
        quantity: line.requestedQty,
      })),
      idempotencyKey: input.idempotencyKey,
      ...(deliveryForCreate ? { delivery: deliveryForCreate } : {}),
    },
    {
      db,
      clock,
      jobQueue: deps?.jobQueue,
      baseUrl: deps?.baseUrl,
      encryptionKey: deps?.encryptionKey,
      env: deps?.env,
    },
  );

  if (isErr(created)) {
    return created;
  }

  const createdOrder = created.value;
  const isFreshOrder = !preExisting;

  // 6. Record versioned consent (terms + privacy) for fresh orders (AC-4)
  if (isFreshOrder) {
    const [termsVersion, privacyVersion] = await Promise.all([
      getSetting("legal.termsVersion", { fresh: true, db }),
      getSetting("legal.privacyVersion", { fresh: true, db }),
    ]);

    const subjectType = actor.realm === "customer" ? "customer" : "guest";
    const subjectRef = actor.realm === "customer" ? actor.id : createdOrder.id;

    await recordConsent(db, {
      subjectType,
      subjectRef,
      purpose: "terms",
      granted: true,
      documentVersion: termsVersion,
    });
    await recordConsent(db, {
      subjectType,
      subjectRef,
      purpose: "privacy",
      granted: true,
      documentVersion: privacyVersion,
    });
    if (input.invoiceCpf && input.acceptInvoiceCpfConsent) {
      await recordConsent(db, {
        subjectType,
        subjectRef,
        purpose: "invoice_cpf",
        granted: true,
        documentVersion: privacyVersion,
      });
    }
  }

  // 7. Mint `view` access token & set signed `sl_oa` cookie (ADR-010, F3a-02/F3a-03)
  await mintAccessToken(db, createdOrder.id, {
    scopes: ["view"],
    ttlMs: VIEW_TOKEN_TTL_MS,
    label: "checkout",
    clock,
  });

  let secret = deps?.cookieSecret;
  if (!secret) {
    try {
      secret = getOrderAccessCookieSecret();
    } catch {
      secret = undefined;
    }
  }

  if (secret) {
    const expiresUnix = Math.floor(now.getTime() / 1_000) + VIEW_COOKIE_TTL_S;
    if (deps?.onSetAccessCookie) {
      const signed = upsertOrderAccessCookie(
        null,
        { p: createdOrder.publicId, s: "v", e: expiresUnix },
        secret,
        now,
      );
      deps.onSetAccessCookie(signed);
    } else {
      try {
        const cookieStore = await nextCookies();
        const existing = cookieStore.get(ORDER_ACCESS_COOKIE_NAME)?.value ?? null;
        const signed = upsertOrderAccessCookie(
          existing,
          { p: createdOrder.publicId, s: "v", e: expiresUnix },
          secret,
          now,
        );
        cookieStore.set({
          name: ORDER_ACCESS_COOKIE_NAME,
          value: signed,
          httpOnly: true,
          sameSite: "lax",
          secure: getEnv().NODE_ENV === "production",
          path: "/",
          maxAge: VIEW_COOKIE_TTL_S,
        });
      } catch {
        // Outside Next.js request lifecycle (e.g. direct integration test without hook)
      }
    }
  }

  return ok({
    orderId: createdOrder.id,
    orderNumber: createdOrder.number,
    publicId: createdOrder.publicId,
    redirectTo: `/pedido/${createdOrder.publicId}`,
  });
}

// ---------------------------------------------------------------------------
// Trier Fiscal Track & Audited CPF Reveal Commands (F3a-05)
// ---------------------------------------------------------------------------

/**
 * Marks an order as entered in Trier (`not_entered` -> `entered`, F3a-05 AC-5).
 * Independent of fulfillment track (AC-8). Cross-unit staff receive `NotFound` (AC-7).
 */
export async function markOrderEnteredInTrier(
  actor: OrderActor,
  rawInput: MarkOrderEnteredInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderFiscalDto, OrderError>> {
  const parsed = markOrderEnteredInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados do lançamento inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    if (!canTransitionFiscalStatus(current.fiscalStatus, "entered")) {
      return err({
        code: "InvalidTransition",
        message:
          current.fiscalStatus === "entered"
            ? "Este pedido já está marcado como lançado no Trier."
            : "Não é possível marcar como lançado no Trier a partir do status fiscal atual.",
      });
    }

    const [updated] = await tx
      .update(order)
      .set({
        fiscalStatus: "entered",
        trierSaleNumber: input.trierSaleNumber,
        updatedAt: now,
      })
      .where(
        and(eq(order.id, current.id), eq(order.fiscalStatus, "not_entered")),
      )
      .returning();

    if (!updated) {
      return err({
        code: "StaleTransition",
        message: "O status fiscal do pedido foi alterado por outra operação.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.fiscal_updated",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        fromFiscalStatus: "not_entered",
        toFiscalStatus: "entered",
        trierSaleNumber: input.trierSaleNumber,
      },
    });

    await emitOrderEvent(tx, {
      type: "order.fiscal_updated",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromFiscalStatus: "not_entered",
        toFiscalStatus: "entered",
        hasSaleNumber: true,
        hasInvoiceNumber: Boolean(updated.trierInvoiceNumber),
        hasInvoiceKey: Boolean(updated.trierInvoiceKey),
        reverted: false,
      },
    });

    return ok({
      orderId: updated.id,
      fiscalStatus: updated.fiscalStatus,
      trierSaleNumber: updated.trierSaleNumber,
      trierInvoiceNumber: updated.trierInvoiceNumber,
      trierInvoiceKey: updated.trierInvoiceKey,
    });
  });
}

/**
 * Marks an order as invoiced (`entered` -> `invoiced`, F3a-05 AC-4, AC-5).
 * Requires `entered` status first and validates optional 44-digit NF-e access key.
 */
export async function markOrderInvoicedInTrier(
  actor: OrderActor,
  rawInput: MarkOrderInvoicedInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderFiscalDto, OrderError>> {
  const parsed = markOrderInvoicedInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados da nota fiscal inválidos.",
    });
  }

  const input = parsed.data;
  const normalizedKey = input.trierInvoiceKey
    ? normalizeNfeAccessKey(input.trierInvoiceKey)
    : null;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    if (!canTransitionFiscalStatus(current.fiscalStatus, "invoiced")) {
      return err({
        code: "InvalidTransition",
        message:
          current.fiscalStatus === "not_entered"
            ? "Lance a venda no Trier antes de registrar a nota fiscal."
            : "Este pedido já possui nota fiscal registrada.",
      });
    }

    const [updated] = await tx
      .update(order)
      .set({
        fiscalStatus: "invoiced",
        trierInvoiceNumber: input.trierInvoiceNumber,
        trierInvoiceKey: normalizedKey,
        updatedAt: now,
      })
      .where(and(eq(order.id, current.id), eq(order.fiscalStatus, "entered")))
      .returning();

    if (!updated) {
      return err({
        code: "StaleTransition",
        message: "O status fiscal do pedido foi alterado por outra operação.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.fiscal_updated",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        fromFiscalStatus: "entered",
        toFiscalStatus: "invoiced",
        trierInvoiceNumber: input.trierInvoiceNumber,
        hasInvoiceKey: Boolean(normalizedKey),
      },
    });

    await emitOrderEvent(tx, {
      type: "order.fiscal_updated",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromFiscalStatus: "entered",
        toFiscalStatus: "invoiced",
        hasSaleNumber: Boolean(updated.trierSaleNumber),
        hasInvoiceNumber: true,
        hasInvoiceKey: Boolean(normalizedKey),
        reverted: false,
      },
    });

    return ok({
      orderId: updated.id,
      fiscalStatus: updated.fiscalStatus,
      trierSaleNumber: updated.trierSaleNumber,
      trierInvoiceNumber: updated.trierInvoiceNumber,
      trierInvoiceKey: updated.trierInvoiceKey,
    });
  });
}

/**
 * Reverts fiscal status by one step (`invoiced` -> `entered`, or `entered` -> `not_entered`, F3a-05 AC-5).
 * Requires a mandatory reason and records an `audit_log` entry.
 */
export async function revertOrderFiscalStatus(
  actor: OrderActor,
  rawInput: RevertOrderFiscalInput,
  deps?: OrderCommandDeps,
): Promise<Result<OrderFiscalDto, OrderError>> {
  const parsed = revertOrderFiscalInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ??
        "Informe um motivo válido para voltar o status fiscal.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  return db.transaction(async (tx) => {
    const current = await lockOrderForUpdate(tx, input.orderId);
    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    const targetStatus = getPreviousFiscalStatus(current.fiscalStatus);
    if (!targetStatus) {
      return err({
        code: "InvalidTransition",
        message: "O pedido já está com status fiscal pendente.",
      });
    }

    const patch =
      targetStatus === "not_entered"
        ? {
            fiscalStatus: targetStatus,
            trierSaleNumber: null,
            trierInvoiceNumber: null,
            trierInvoiceKey: null,
            updatedAt: now,
          }
        : {
            fiscalStatus: targetStatus,
            trierInvoiceNumber: null,
            trierInvoiceKey: null,
            updatedAt: now,
          };

    const [updated] = await tx
      .update(order)
      .set(patch)
      .where(
        and(
          eq(order.id, current.id),
          eq(order.fiscalStatus, current.fiscalStatus),
        ),
      )
      .returning();

    if (!updated) {
      return err({
        code: "StaleTransition",
        message: "O status fiscal do pedido foi alterado por outra operação.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.fiscal_reverted",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        fromFiscalStatus: current.fiscalStatus,
        toFiscalStatus: targetStatus,
        reason: input.reason,
      },
    });

    await emitOrderEvent(tx, {
      type: "order.fiscal_updated",
      orderId: current.id,
      payload: {
        unitId: current.unitId,
        fromFiscalStatus: current.fiscalStatus,
        toFiscalStatus: targetStatus,
        hasSaleNumber: Boolean(updated.trierSaleNumber),
        hasInvoiceNumber: Boolean(updated.trierInvoiceNumber),
        hasInvoiceKey: Boolean(updated.trierInvoiceKey),
        reverted: true,
      },
    });

    return ok({
      orderId: updated.id,
      fiscalStatus: updated.fiscalStatus,
      trierSaleNumber: updated.trierSaleNumber,
      trierInvoiceNumber: updated.trierInvoiceNumber,
      trierInvoiceKey: updated.trierInvoiceKey,
    });
  });
}

/**
 * Decrypts and reveals the customer's optional invoice CPF on demand (F3a-05 AC-2, AC-3, AC-7).
 * Records an `audit_log` entry (`order.cpf_revealed`) with actor and order ID, NEVER the CPF value.
 */
export async function revealOrderCpf(
  actor: OrderActor,
  rawInput: RevealOrderCpfInput,
  deps?: OrderCommandDeps,
): Promise<Result<RevealedOrderCpfDto, OrderError>> {
  const parsed = revealOrderCpfInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Pedido inválido.",
    });
  }

  const db = deps?.db ?? getDb();

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        id: order.id,
        number: order.number,
        unitId: order.unitId,
        invoiceCpfEnc: order.invoiceCpfEnc,
      })
      .from(order)
      .where(eq(order.id, parsed.data.orderId))
      .limit(1);

    if (!current) {
      return err({ code: "NotFound", message: "Pedido não encontrado." });
    }

    const authz = authorizeStaffOrderAction(
      actor,
      "order.record_trier",
      current.unitId,
    );
    if (isErr(authz)) {
      return authz;
    }

    if (!current.invoiceCpfEnc) {
      return err({
        code: "NotFound",
        message: "Este pedido não possui CPF na nota.",
      });
    }

    let cpfDigits: string;
    try {
      cpfDigits = decrypt(current.invoiceCpfEnc, deps?.encryptionKey);
    } catch {
      return err({
        code: "ValidationError",
        message: "Não foi possível decifrar o CPF deste pedido.",
      });
    }

    const meta = getOrderActorMeta(actor);
    await recordAudit(tx, {
      actor: { id: meta.actorId, role: meta.auditRole },
      action: "order.cpf_revealed",
      entityType: "order",
      entityId: current.id,
      unitId: current.unitId,
      payload: {
        orderNumber: current.number,
      },
    });

    return ok({
      orderId: current.id,
      cpfFormatted: formatCpf(cpfDigits),
      cpfDigits,
    });
  });
}

export {
  mintAccessToken,
  redeemAccessToken,
  revokeAccessTokens,
  VIEW_TOKEN_TTL_MS,
  type MintAccessTokenInput,
  type MintAccessTokenResult,
  type RedeemedTokenResult,
} from "./tokens";

export {
  purgeExpiredOrderAccessTokens,
  runExpirePendingOrdersJob,
  runExpireReservationsJob,
  runPickupHoldJob,
  runPurgeExpiredInvoiceCpfs,
  runSlaAlertsJob,
  type ExpirePendingResult,
  type ExpireReservationsJobResult,
  type LifecycleJobDeps,
  type PickupHoldJobResult,
  type PurgeCpfResult,
  type SlaAlertsJobResult,
} from "./lifecycle";

export {
  eraseOrderSubjectData,
  ordersPrivacyEraser,
} from "./privacy-commands";
