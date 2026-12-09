import "server-only";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { normalizeTimeHHMM } from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { CommandDeps } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { authorize, type Actor } from "@/modules/identity/queries";
import { getAvailableDeliverySlots } from "./booking";
import {
  deliverySlotScheduleInputSchema,
  type AvailableDeliverySlotsDto,
  type DeliveryFeeBandDto,
  type DeliverySlotRuleDto,
  type DeliverySlotScheduleDto,
  type DeliverySlotScheduleInput,
  type FulfillmentError,
  type UnitDeliveryConfigDto,
} from "./dto";
import { deliveryFeeBand, deliverySlotBooking, deliverySlotRule } from "./schema";
import {
  buildDeliverySlotScheduleView,
  resolveScheduleDateRange,
} from "./slots";

export async function listDeliveryFeeBands(
  actor: Actor,
  unitId: string,
  deps?: CommandDeps,
): Promise<Result<DeliveryFeeBandDto[], FulfillmentError>> {
  const authz = authorize(actor, "settings.delivery_manage", { unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(deliveryFeeBand)
    .where(eq(deliveryFeeBand.unitId, unitId))
    .orderBy(asc(deliveryFeeBand.sort));

  return ok(
    rows.map((row) => ({
      id: row.id,
      unitId: row.unitId,
      maxDistanceM: row.maxDistanceM,
      feeCents: row.feeCents,
      sort: row.sort,
    })),
  );
}

export async function listDeliverySlotRules(
  actor: Actor,
  unitId: string,
  deps?: CommandDeps,
): Promise<Result<DeliverySlotRuleDto[], FulfillmentError>> {
  const authz = authorize(actor, "settings.delivery_manage", { unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(deliverySlotRule)
    .where(eq(deliverySlotRule.unitId, unitId))
    .orderBy(asc(deliverySlotRule.weekday), asc(deliverySlotRule.starts));

  return ok(
    rows.map((row) => ({
      id: row.id,
      unitId: row.unitId,
      weekday: row.weekday,
      starts: normalizeTimeHHMM(row.starts),
      ends: normalizeTimeHHMM(row.ends),
      slotMinutes: row.slotMinutes,
      capacity: row.capacity,
    })),
  );
}

export async function getUnitDeliveryConfig(
  actor: Actor,
  unitId: string,
  deps?: CommandDeps,
): Promise<Result<UnitDeliveryConfigDto, FulfillmentError>> {
  const bandsResult = await listDeliveryFeeBands(actor, unitId, deps);
  if (isErr(bandsResult)) {
    return bandsResult;
  }

  const rulesResult = await listDeliverySlotRules(actor, unitId, deps);
  if (isErr(rulesResult)) {
    return rulesResult;
  }

  return ok({
    bands: bandsResult.value,
    rules: rulesResult.value,
  });
}

/**
 * Loads the day/week delivery slot capacity & active booking count view for `/admin/entregas`
 * (F3d-04 AC-1, AC-4, Decision f).
 *
 * - Requires `order.view_unit` on the requested `unitId`.
 * - Cross-unit staff receive `NOT_FOUND` (never `FORBIDDEN`) so unit existence/data is not leaked.
 * - Counts ONLY active (`tentative` + `confirmed`) bookings; `released` bookings never count.
 * - Uses the existing `(unit_id, slot_date)` index on `delivery_slot_booking`.
 */
export async function getDeliverySlotSchedule(
  actor: Actor,
  rawInput: DeliverySlotScheduleInput,
  deps?: CommandDeps & { clock?: Clock },
): Promise<Result<DeliverySlotScheduleDto, FulfillmentError>> {
  const parsed = deliverySlotScheduleInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Parâmetros de agenda inválidos.",
    });
  }

  const input = parsed.data;
  if (actor.realm !== "staff") {
    return err({
      code: "FORBIDDEN",
      message: "Acesso restrito à equipe autorizada.",
    });
  }

  if (!actor.isAdmin && !actor.unitIds.includes(input.unitId)) {
    return err({
      code: "NOT_FOUND",
      message: "Unidade não encontrada.",
    });
  }

  const authz = authorize(actor, "order.view_unit", { unitId: input.unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const range = resolveScheduleDateRange({
    view: input.view,
    date: input.date,
    now,
  });

  const [ruleRows, bookingRows] = await Promise.all([
    db
      .select()
      .from(deliverySlotRule)
      .where(eq(deliverySlotRule.unitId, input.unitId))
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
          eq(deliverySlotBooking.unitId, input.unitId),
          gte(deliverySlotBooking.slotDate, range.startDate),
          lte(deliverySlotBooking.slotDate, range.endDate),
          inArray(deliverySlotBooking.status, ["tentative", "confirmed"]),
        ),
      ),
  ]);

  const schedule = buildDeliverySlotScheduleView({
    view: input.view,
    date: input.date,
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
  });

  return ok({
    unitId: input.unitId,
    view: input.view,
    ...schedule,
  });
}

/**
 * Loads available delivery slots for staff rescheduling (F3d-04 / REV-4).
 *
 * - Requires `order.update_fulfillment` on `unitId` (same permission protecting reschedule).
 * - Cross-unit staff and non-existent units receive identical `NOT_FOUND` so unit
 *   existence/data is never leaked.
 */
export async function getAvailableDeliverySlotsForStaff(
  actor: Actor,
  unitId: string,
  deps?: CommandDeps & { clock?: Clock; horizonDays?: number },
): Promise<Result<AvailableDeliverySlotsDto, FulfillmentError>> {
  const parsedUnitId = z.uuid("Unidade inválida.").safeParse(unitId);
  if (!parsedUnitId.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsedUnitId.error.issues[0]?.message ?? "Unidade inválida.",
    });
  }

  if (actor.realm !== "staff") {
    return err({
      code: "FORBIDDEN",
      message: "Acesso restrito à equipe autorizada.",
    });
  }

  if (!actor.isAdmin && !actor.unitIds.includes(parsedUnitId.data)) {
    return err({
      code: "NOT_FOUND",
      message: "Unidade não encontrada.",
    });
  }

  const authz = authorize(actor, "order.update_fulfillment", {
    unitId: parsedUnitId.data,
  });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const [unitRow] = await db
    .select({ id: unit.id })
    .from(unit)
    .where(eq(unit.id, parsedUnitId.data))
    .limit(1);

  if (!unitRow) {
    return err({
      code: "NOT_FOUND",
      message: "Unidade não encontrada.",
    });
  }

  const data = await getAvailableDeliverySlots(parsedUnitId.data, {
    db,
    clock: deps?.clock,
    horizonDays: deps?.horizonDays,
  });
  return ok(data);
}

export {
  OUTSIDE_CITY_MESSAGE,
  quoteDelivery,
  type QuoteDeliveryDeps,
} from "./quote";
export { getAvailableDeliverySlots };
