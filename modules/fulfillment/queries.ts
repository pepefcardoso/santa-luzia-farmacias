import "server-only";
import { asc, eq } from "drizzle-orm";
import { normalizeTimeHHMM } from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import type { CommandDeps } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import type {
  DeliveryFeeBandDto,
  DeliverySlotRuleDto,
  FulfillmentError,
  UnitDeliveryConfigDto,
} from "./dto";
import { deliveryFeeBand, deliverySlotRule } from "./schema";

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

export {
  OUTSIDE_CITY_MESSAGE,
  quoteDelivery,
  type QuoteDeliveryDeps,
} from "./quote";
export { getAvailableDeliverySlots } from "./booking";
