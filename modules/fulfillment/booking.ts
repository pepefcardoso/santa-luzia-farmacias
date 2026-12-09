import "server-only";
import { and, asc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import {
  addCalendarDays,
  getSaoPauloParts,
  normalizeTimeHHMM,
  parseTimeToMinutes,
  saoPauloLocalToUtcMs,
} from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import {
  getSetting,
  getUnitHours,
  listUnitClosures,
} from "@/modules/settings/queries";
import type {
  AvailableDeliverySlotsDto,
  DeliverySlotBookingError,
  GeneratedDeliverySlot,
  RescheduleDeliverySlotInput,
  RescheduleDeliverySlotResultDto,
  ReserveDeliverySlotInput,
  ReserveDeliverySlotResultDto,
} from "./dto";
import { deliverySlotBooking, deliverySlotRule } from "./schema";
import { deriveSlotLockKeys, sortSlotLockKeys } from "./slot-lock";
import { generateSlots } from "./slots";

const DEFAULT_HORIZON_DAYS = 7;

function parseYmd(dateStr: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/**
 * Loads available delivery slots for the next 7 days (default) for a unit,
 * combining `delivery_slot_rule`, `unit_hours`, `unit_closure`, `delivery.*` settings,
 * and active (`tentative` + `confirmed`) `delivery_slot_booking` rows (F3d-03).
 */
export async function getAvailableDeliverySlots(
  unitId: string,
  deps?: { db?: DbExecutor; clock?: Clock; horizonDays?: number },
): Promise<AvailableDeliverySlotsDto> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const horizonDays = deps?.horizonDays ?? DEFAULT_HORIZON_DAYS;

  const deliveryEnabled = await getSetting("delivery.enabled", {
    unitId,
    db,
    fresh: true,
  });

  if (!deliveryEnabled) {
    return { deliveryEnabled: false, slots: [] };
  }

  const startLocal = getSaoPauloParts(now);
  const startDateStr = addCalendarDays(
    startLocal.year,
    startLocal.month,
    startLocal.day,
    0,
  ).dateStr;
  const endDateStr = addCalendarDays(
    startLocal.year,
    startLocal.month,
    startLocal.day,
    Math.max(0, horizonDays - 1),
  ).dateStr;

  const [leadTimeMinutes, cutoffMinutes, hours, closures, ruleRows, bookingRows] =
    await Promise.all([
      getSetting("delivery.leadTimeMinutes", { unitId, db, fresh: true }),
      getSetting("delivery.cutoffMinutes", { unitId, db, fresh: true }),
      getUnitHours(unitId, { db }),
      listUnitClosures({ unitId, includeGlobal: true, db }),
      db
        .select()
        .from(deliverySlotRule)
        .where(eq(deliverySlotRule.unitId, unitId))
        .orderBy(asc(deliverySlotRule.weekday), asc(deliverySlotRule.starts)),
      db
        .select({
          slotDate: deliverySlotBooking.slotDate,
          starts: deliverySlotBooking.starts,
          ends: deliverySlotBooking.ends,
          status: deliverySlotBooking.status,
        })
        .from(deliverySlotBooking)
        .where(
          and(
            eq(deliverySlotBooking.unitId, unitId),
            gte(deliverySlotBooking.slotDate, startDateStr),
            lte(deliverySlotBooking.slotDate, endDateStr),
            inArray(deliverySlotBooking.status, ["tentative", "confirmed"]),
          ),
        ),
    ]);

  const slots = generateSlots({
    hours,
    closures,
    rules: ruleRows.map((r) => ({
      weekday: r.weekday,
      starts: normalizeTimeHHMM(r.starts),
      ends: normalizeTimeHHMM(r.ends),
      slotMinutes: r.slotMinutes,
      capacity: r.capacity,
    })),
    bookings: bookingRows.map((b) => ({
      slotDate: b.slotDate,
      starts: normalizeTimeHHMM(b.starts),
      ends: normalizeTimeHHMM(b.ends),
      status: b.status,
    })),
    now,
    leadTimeMinutes,
    cutoffMinutes,
    horizonDays,
  });

  return { deliveryEnabled: true, slots };
}

async function validateSlotUnderLock(
  tx: DbExecutor,
  input: {
    unitId: string;
    slotDate: string;
    starts: string;
    ends: string;
    now: Date;
    horizonDays?: number;
    excludeOrderId?: string;
    skipLock?: boolean;
  },
): Promise<Result<GeneratedDeliverySlot, DeliverySlotBookingError>> {
  const { unitId, slotDate, now, horizonDays = DEFAULT_HORIZON_DAYS } = input;
  const startsHHMM = normalizeTimeHHMM(input.starts);
  const endsHHMM = normalizeTimeHHMM(input.ends);

  if (!input.skipLock) {
    // Acquire transactional advisory lock BEFORE any inventory lock (Decision a)
    const [lockK1, lockK2] = deriveSlotLockKeys(
      unitId,
      slotDate,
      startsHHMM,
      endsHHMM,
    );
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${lockK1}, ${lockK2})`);
  }

  const deliveryEnabled = await getSetting("delivery.enabled", {
    unitId,
    db: tx,
    fresh: true,
  });
  if (!deliveryEnabled) {
    return err({
      code: "DELIVERY_DISABLED",
      message: "A entrega não está disponível para esta unidade no momento.",
    });
  }

  const parsedDate = parseYmd(slotDate);
  if (!parsedDate) {
    return err({
      code: "SLOT_UNAVAILABLE",
      message: "Data da janela de entrega inválida.",
    });
  }

  let startsMin: number;
  let endsMin: number;
  try {
    startsMin = parseTimeToMinutes(startsHHMM);
    endsMin = parseTimeToMinutes(endsHHMM);
  } catch {
    return err({
      code: "SLOT_UNAVAILABLE",
      message: "Horário da janela de entrega inválido.",
    });
  }

  if (startsMin >= endsMin) {
    return err({
      code: "SLOT_UNAVAILABLE",
      message: "Horário inicial da janela deve ser anterior ao horário final.",
    });
  }

  const [leadTimeMinutes, cutoffMinutes, hours, closures, ruleRows] =
    await Promise.all([
      getSetting("delivery.leadTimeMinutes", { unitId, db: tx, fresh: true }),
      getSetting("delivery.cutoffMinutes", { unitId, db: tx, fresh: true }),
      getUnitHours(unitId, { db: tx }),
      listUnitClosures({ unitId, includeGlobal: true, db: tx }),
      tx
        .select()
        .from(deliverySlotRule)
        .where(eq(deliverySlotRule.unitId, unitId))
        .orderBy(asc(deliverySlotRule.weekday), asc(deliverySlotRule.starts)),
    ]);

  const slotStartMs = saoPauloLocalToUtcMs(
    parsedDate.year,
    parsedDate.month,
    parsedDate.day,
    startsMin,
  );
  const nowMs = now.getTime();

  if (slotStartMs <= nowMs) {
    return err({
      code: "SLOT_IN_PAST",
      message: "Esta janela de entrega já passou. Escolha outro horário.",
    });
  }

  const minStartMs = nowMs + Math.max(0, leadTimeMinutes) * 60_000;
  if (slotStartMs < minStartMs) {
    return err({
      code: "SLOT_WITHIN_LEAD_TIME",
      message:
        "Esta janela está muito próxima do horário atual. Escolha um horário mais adiante.",
    });
  }

  // Generate valid slots ignoring bookings first to distinguish rules/hours/cutoff vs full capacity
  const rulesOnlySlots = generateSlots({
    hours,
    closures,
    rules: ruleRows.map((r) => ({
      weekday: r.weekday,
      starts: normalizeTimeHHMM(r.starts),
      ends: normalizeTimeHHMM(r.ends),
      slotMinutes: r.slotMinutes,
      capacity: r.capacity,
    })),
    bookings: [],
    now,
    leadTimeMinutes,
    cutoffMinutes,
    horizonDays,
  });

  const matchingSlot = rulesOnlySlots.find(
    (s) => s.date === slotDate && s.starts === startsHHMM && s.ends === endsHHMM,
  );

  if (!matchingSlot) {
    return err({
      code: "SLOT_UNAVAILABLE",
      message:
        "A janela de entrega selecionada não está disponível. Escolha outro horário.",
    });
  }

  // Count active (`tentative` + `confirmed`) bookings inside the advisory lock (AC-1).
  // When rescheduling, exclude the order's own booking so it never counts against itself (F3d-04 Decision e).
  const countConditions = [
    eq(deliverySlotBooking.unitId, unitId),
    eq(deliverySlotBooking.slotDate, slotDate),
    eq(deliverySlotBooking.starts, startsHHMM),
    eq(deliverySlotBooking.ends, endsHHMM),
    inArray(deliverySlotBooking.status, ["tentative", "confirmed"]),
  ];
  if (input.excludeOrderId) {
    countConditions.push(ne(deliverySlotBooking.orderId, input.excludeOrderId));
  }

  const [countRow] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(deliverySlotBooking)
    .where(and(...countConditions));

  const bookedCount = Number(countRow?.count ?? 0);
  if (bookedCount >= matchingSlot.capacity) {
    return err({
      code: "SLOT_FULL",
      message:
        "Esta janela de entrega já atingiu o limite de pedidos. Escolha outro horário.",
    });
  }

  return ok({
    ...matchingSlot,
    bookedCount,
    remainingCapacity: matchingSlot.capacity - bookedCount,
  });
}

/**
 * Reserves a delivery slot (`status = 'tentative'`) inside the caller's transaction
 * under `pg_advisory_xact_lock` (F3d-03 AC-1, AC-8).
 * Any subsequent rollback of the order transaction automatically rolls back the booking
 * and releases the advisory lock.
 */
export async function reserveDeliverySlot(
  tx: DbExecutor,
  input: ReserveDeliverySlotInput,
  deps?: { clock?: Clock },
): Promise<Result<ReserveDeliverySlotResultDto, DeliverySlotBookingError>> {
  const now = (deps?.clock ?? systemClock).now();
  const startsHHMM = normalizeTimeHHMM(input.starts);
  const endsHHMM = normalizeTimeHHMM(input.ends);

  const validated = await validateSlotUnderLock(tx, {
    unitId: input.unitId,
    slotDate: input.slotDate,
    starts: startsHHMM,
    ends: endsHHMM,
    now,
  });
  if (!validated.ok) {
    return validated;
  }

  const slot = validated.value;
  const [inserted] = await tx
    .insert(deliverySlotBooking)
    .values({
      orderId: input.orderId,
      unitId: input.unitId,
      slotDate: input.slotDate,
      starts: startsHHMM,
      ends: endsHHMM,
      status: "tentative",
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: deliverySlotBooking.id });

  return ok({
    bookingId: inserted!.id,
    slotDate: slot.date,
    starts: slot.starts,
    ends: slot.ends,
    startsAt: slot.startsAt,
    endsAt: slot.endsAt,
  });
}

/**
 * Transitions a delivery slot booking from `tentative` to `confirmed` when staff confirms
 * the order (`confirmOrder`, Decision e). Idempotent no-op for pickup orders or already-confirmed bookings.
 */
export async function confirmDeliverySlotBooking(
  tx: DbExecutor,
  orderId: string,
  now: Date,
): Promise<{ confirmed: boolean }> {
  const updated = await tx
    .update(deliverySlotBooking)
    .set({ status: "confirmed", updatedAt: now })
    .where(
      and(
        eq(deliverySlotBooking.orderId, orderId),
        eq(deliverySlotBooking.status, "tentative"),
      ),
    )
    .returning({ id: deliverySlotBooking.id });

  return { confirmed: updated.length > 0 };
}

/**
 * Idempotently releases an active (`tentative` or `confirmed`) delivery slot booking
 * (`status = 'released'`, NEVER deletes — F3d-03 AC-2).
 */
export async function releaseDeliverySlotBooking(
  tx: DbExecutor,
  orderId: string,
  now: Date,
): Promise<{ released: boolean }> {
  const updated = await tx
    .update(deliverySlotBooking)
    .set({ status: "released", updatedAt: now })
    .where(
      and(
        eq(deliverySlotBooking.orderId, orderId),
        inArray(deliverySlotBooking.status, ["tentative", "confirmed"]),
      ),
    )
    .returning({ id: deliverySlotBooking.id });

  return { released: updated.length > 0 };
}

/**
 * Revalidates capacity and time window for a previously released booking when an
 * `EXPIRED` delivery order is reopened (`reopenOrder`, Decision e / AC-2).
 * Refuses with typed error if the original slot is now past, within leadTime, outside hours, or full.
 */
export async function reacquireDeliverySlotBooking(
  tx: DbExecutor,
  input: { orderId: string; unitId: string; now: Date },
): Promise<Result<{ reacquired: boolean }, DeliverySlotBookingError>> {
  const [existing] = await tx
    .select()
    .from(deliverySlotBooking)
    .where(eq(deliverySlotBooking.orderId, input.orderId))
    .limit(1);

  if (!existing) {
    return ok({ reacquired: false });
  }

  if (existing.status === "tentative" || existing.status === "confirmed") {
    return ok({ reacquired: false });
  }

  const validated = await validateSlotUnderLock(tx, {
    unitId: input.unitId,
    slotDate: existing.slotDate,
    starts: existing.starts,
    ends: existing.ends,
    now: input.now,
  });
  if (!validated.ok) {
    return validated;
  }

  await tx
    .update(deliverySlotBooking)
    .set({ status: "tentative", updatedAt: input.now })
    .where(
      and(
        eq(deliverySlotBooking.id, existing.id),
        eq(deliverySlotBooking.status, "released"),
      ),
    );

  return ok({ reacquired: true });
}

/**
 * Atomically reschedules an order's delivery slot booking inside the caller's transaction
 * (F3d-04 AC-2, Decision e).
 *
 * Deadlock-free lock ordering:
 * - Derives advisory lock keys for BOTH the previous slot and the target slot via
 *   `deriveSlotLockKeys`, sorts them deterministically via `sortSlotLockKeys`, and acquires
 *   both `pg_advisory_xact_lock(k1, k2)` in that canonical order before validating capacity.
 * - Refuses rescheduling to the exact same active slot (`SAME_SLOT`).
 * - Excludes `orderId` from the target slot's active booking count.
 * - Updates the single `order_id`-unique booking row in place, atomically releasing capacity
 *   on the old slot and reserving capacity on the new slot.
 */
export async function rescheduleDeliverySlotBooking(
  tx: DbExecutor,
  input: RescheduleDeliverySlotInput,
): Promise<Result<RescheduleDeliverySlotResultDto, DeliverySlotBookingError>> {
  const newDate = input.slotDate.trim();
  const newStarts = normalizeTimeHHMM(input.starts);
  const newEnds = normalizeTimeHHMM(input.ends);

  const [existing] = await tx
    .select()
    .from(deliverySlotBooking)
    .where(eq(deliverySlotBooking.orderId, input.orderId))
    .limit(1);

  if (!existing) {
    return err({
      code: "SLOT_UNAVAILABLE",
      message: "Reserva de janela de entrega não encontrada para este pedido.",
    });
  }

  const prevDate = existing.slotDate.trim();
  const prevStarts = normalizeTimeHHMM(existing.starts);
  const prevEnds = normalizeTimeHHMM(existing.ends);

  // Explicit refusal / no-op when target slot equals current active slot (Decision e)
  if (
    (existing.status === "tentative" || existing.status === "confirmed") &&
    prevDate === newDate &&
    prevStarts === newStarts &&
    prevEnds === newEnds
  ) {
    return err({
      code: "SAME_SLOT",
      message: "O pedido já está agendado para esta janela de entrega.",
    });
  }

  // Acquire both old and new slot advisory locks in deterministic sorted order (Decision e)
  const orderedLocks = sortSlotLockKeys([
    deriveSlotLockKeys(input.unitId, prevDate, prevStarts, prevEnds),
    deriveSlotLockKeys(input.unitId, newDate, newStarts, newEnds),
  ]);
  for (const [k1, k2] of orderedLocks) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${k1}, ${k2})`);
  }

  const validated = await validateSlotUnderLock(tx, {
    unitId: input.unitId,
    slotDate: newDate,
    starts: newStarts,
    ends: newEnds,
    now: input.now,
    horizonDays: input.horizonDays,
    excludeOrderId: input.orderId,
    skipLock: true,
  });

  if (!validated.ok) {
    return validated;
  }

  const nextStatus =
    existing.status === "released" ? "confirmed" : existing.status;

  await tx
    .update(deliverySlotBooking)
    .set({
      slotDate: newDate,
      starts: newStarts,
      ends: newEnds,
      status: nextStatus,
      updatedAt: input.now,
    })
    .where(eq(deliverySlotBooking.id, existing.id));

  const slot = validated.value;
  return ok({
    bookingId: existing.id,
    previousSlot: {
      slotDate: prevDate,
      starts: prevStarts,
      ends: prevEnds,
    },
    newSlot: {
      slotDate: slot.date,
      starts: slot.starts,
      ends: slot.ends,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
    },
  });
}
