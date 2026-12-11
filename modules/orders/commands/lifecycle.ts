import "server-only";
import { and, eq } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock } from "@/lib/time";
import { confirmDeliverySlotBooking, reacquireDeliverySlotBooking, releaseDeliverySlotBooking } from "@/modules/fulfillment/commands";
import { adjustReservation, applyStockBatch, releaseReservation, reserve } from "@/modules/inventory/commands";
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { requestAutomaticOrderRefund } from "@/modules/payments/commands";
import { getSetting } from "@/modules/settings/queries";
import { cancelOrderInputSchema, PUBLIC_ORDER_ID_REGEX, rejectOrderInputSchema, reviseOrderInputSchema, type CancelOrderInput, type OrderDto, type OrderError, type OrderStatus, type OrderViewer, type RejectOrderInput, type ReviseOrderInput } from "../dto";
import { emitOrderEvent } from "../events";
import { emailsForTransition } from "../notifications";
import { authorizeStaffOrderAction, getOrderActorMeta, type OrderActor } from "../policies";
import { order, orderItem, orderRevision, type OrderItemRow } from "../schema";
import { canTransition, isRevisableStatus } from "../state-machine";
import { revokeAccessTokens } from "../tokens";
import { type OrderCommandDeps, buildConflictError, checkOptimisticLock, mapOrder, lockOrderForUpdate, loadOrderItems, transitionOrderRow } from "./shared";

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
