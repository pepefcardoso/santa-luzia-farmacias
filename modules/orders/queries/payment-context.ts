import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import type { CustomerActor } from "@/modules/identity/dto";
import { ANON_ACTOR, getCustomerActor, type AnonActor } from "@/modules/identity/queries";
import { hasActiveReservation } from "@/modules/inventory/queries";
import { getUnitProfile } from "@/modules/settings/queries";
import { PUBLIC_ORDER_ID_REGEX, type OrderError, type OrderStatus, type OrderViewer, type PayPageOrderDto } from "../dto";
import { order, orderItem } from "../schema";
import { getOrderViewer } from "./public-viewer";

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
