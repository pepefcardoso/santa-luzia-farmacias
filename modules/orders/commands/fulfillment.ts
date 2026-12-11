import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock } from "@/lib/time";
import { rescheduleDeliverySlotBooking } from "@/modules/fulfillment/commands";
import { commitReservation, extendReservation } from "@/modules/inventory/commands";
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { isReschedulableDeliveryStatus, optionalDeliveryNoteSchema, recordDeliveryAttemptFailedInputSchema, recordStorePaymentInputSchema, rescheduleDeliveryInputSchema, type MarkReadyResult, type OrderDto, type OrderError, type RecordDeliveryAttemptFailedInput, type RecordDeliveryAttemptFailedResult, type RecordStorePaymentInput, type RescheduleDeliveryInput, type RescheduleDeliveryResult } from "../dto";
import { emitOrderEvent } from "../events";
import { emailsForTransition } from "../notifications";
import { authorizeStaffOrderAction, getOrderActorMeta, type OrderActor } from "../policies";
import { order, orderStatusHistory } from "../schema";
import { canTransition } from "../state-machine";
import { type OrderCommandDeps, PREPARING_RESERVATION_HOLD_MS, checkOptimisticLock, mapOrder, lockOrderForUpdate, loadOrderItems, transitionOrderRow } from "./shared";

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


