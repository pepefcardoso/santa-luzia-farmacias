import "server-only";
import { asc, eq } from "drizzle-orm";
import { normalizeTimeHHMM } from "@/lib/business-hours";
import { invalidateTags } from "@/lib/cache-tags";
import { recordAudit } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import { withTransaction } from "@/lib/db/transaction";
import type { CommandDeps } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import { getSetting, getUnitHours } from "@/modules/settings/queries";
import {
  replaceDeliveryFeeBandsInputSchema,
  replaceDeliverySlotRulesInputSchema,
  type DeliveryFeeBandDto,
  type DeliverySlotRuleDto,
  type FulfillmentError,
  type ReplaceDeliveryFeeBandsInput,
  type ReplaceDeliverySlotRulesInput,
  type ReplaceDeliverySlotRulesOutputDto,
} from "./dto";
import { validateDeliveryFeeBands } from "./pricing";
import { deliveryFeeBand, deliverySlotRule } from "./schema";
import {
  checkSlotRulesAgainstUnitHours,
  validateDeliverySlotRules,
} from "./slots";

export async function replaceDeliveryFeeBands(
  actor: Actor,
  rawInput: ReplaceDeliveryFeeBandsInput,
  deps?: CommandDeps,
): Promise<Result<DeliveryFeeBandDto[], FulfillmentError>> {
  const parsed = replaceDeliveryFeeBandsInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Faixas de frete inválidas.",
    });
  }

  const input = parsed.data;
  const authz = authorize(actor, "settings.delivery_manage", {
    unitId: input.unitId,
  });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const txResult = await withTransaction(
    async (tx) => {
      const [u] = await tx
        .select({ id: unit.id })
        .from(unit)
        .where(eq(unit.id, input.unitId))
        .limit(1);

      if (!u) {
        return err<FulfillmentError>({
          code: "NOT_FOUND",
          message: "Unidade não encontrada.",
        });
      }

      const maxDistanceM =
        input.maxDistanceM ??
        (await getSetting("delivery.maxDistanceM", {
          unitId: input.unitId,
          db: tx,
          fresh: true,
        }));

      const validation = validateDeliveryFeeBands(input.bands, maxDistanceM);
      if (!validation.valid) {
        return err<FulfillmentError>({
          code: "VALIDATION_ERROR",
          message: validation.error ?? "Faixas de frete inválidas.",
        });
      }

      const beforeRows = await tx
        .select()
        .from(deliveryFeeBand)
        .where(eq(deliveryFeeBand.unitId, input.unitId))
        .orderBy(asc(deliveryFeeBand.sort));

      const beforeSnapshot = beforeRows.map((row) => ({
        maxDistanceM: row.maxDistanceM,
        feeCents: row.feeCents,
        sort: row.sort,
      }));

      await tx
        .delete(deliveryFeeBand)
        .where(eq(deliveryFeeBand.unitId, input.unitId));

      let insertedRows: DeliveryFeeBandDto[] = [];
      if (input.bands.length > 0) {
        const rows = await tx
          .insert(deliveryFeeBand)
          .values(
            input.bands.map((band, index) => ({
              unitId: input.unitId,
              maxDistanceM: band.maxDistanceM,
              feeCents: band.feeCents,
              sort: band.sort ?? index,
            })),
          )
          .returning();

        insertedRows = rows
          .map((row) => ({
            id: row.id,
            unitId: row.unitId,
            maxDistanceM: row.maxDistanceM,
            feeCents: row.feeCents,
            sort: row.sort,
          }))
          .sort((a, b) => a.sort - b.sort);
      }

      const afterSnapshot = insertedRows.map((row) => ({
        maxDistanceM: row.maxDistanceM,
        feeCents: row.feeCents,
        sort: row.sort,
      }));

      await recordAudit(tx, {
        actor: { id: actorId, role: actorRole },
        action: "fulfillment.fee_bands_replace",
        entityType: "delivery_fee_band",
        entityId: input.unitId,
        unitId: input.unitId,
        payload: {
          unitId: input.unitId,
          maxDistanceM,
          before: beforeSnapshot,
          after: afterSnapshot,
        },
      });

      return ok(insertedRows);
    },
    { db },
  );

  if (isErr(txResult)) {
    return txResult;
  }

  invalidateTags([
    "settings",
    `settings:unit:${input.unitId}`,
    `fulfillment:unit:${input.unitId}`,
  ]);
  return txResult;
}

export async function replaceDeliverySlotRules(
  actor: Actor,
  rawInput: ReplaceDeliverySlotRulesInput,
  deps?: CommandDeps,
): Promise<Result<ReplaceDeliverySlotRulesOutputDto, FulfillmentError>> {
  const parsed = replaceDeliverySlotRulesInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message:
        parsed.error.issues[0]?.message ?? "Regras de janela inválidas.",
    });
  }

  const input = parsed.data;
  const authz = authorize(actor, "settings.delivery_manage", {
    unitId: input.unitId,
  });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const validation = validateDeliverySlotRules(input.rules);
  if (!validation.valid) {
    return err({
      code: "VALIDATION_ERROR",
      message: validation.error ?? "Regras de janela inválidas.",
    });
  }

  const db = deps?.db ?? getDb();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const txResult = await withTransaction(
    async (tx) => {
      const [u] = await tx
        .select({ id: unit.id })
        .from(unit)
        .where(eq(unit.id, input.unitId))
        .limit(1);

      if (!u) {
        return err<FulfillmentError>({
          code: "NOT_FOUND",
          message: "Unidade não encontrada.",
        });
      }

      const hours = await getUnitHours(input.unitId, { db: tx });
      const warnings = checkSlotRulesAgainstUnitHours(input.rules, hours);

      const beforeRows = await tx
        .select()
        .from(deliverySlotRule)
        .where(eq(deliverySlotRule.unitId, input.unitId))
        .orderBy(asc(deliverySlotRule.weekday), asc(deliverySlotRule.starts));

      const beforeSnapshot = beforeRows.map((row) => ({
        weekday: row.weekday,
        starts: normalizeTimeHHMM(row.starts),
        ends: normalizeTimeHHMM(row.ends),
        slotMinutes: row.slotMinutes,
        capacity: row.capacity,
      }));

      await tx
        .delete(deliverySlotRule)
        .where(eq(deliverySlotRule.unitId, input.unitId));

      let insertedRows: DeliverySlotRuleDto[] = [];
      if (input.rules.length > 0) {
        const rows = await tx
          .insert(deliverySlotRule)
          .values(
            input.rules.map((rule) => ({
              unitId: input.unitId,
              weekday: rule.weekday,
              starts: normalizeTimeHHMM(rule.starts),
              ends: normalizeTimeHHMM(rule.ends),
              slotMinutes: rule.slotMinutes,
              capacity: rule.capacity,
            })),
          )
          .returning();

        insertedRows = rows
          .map((row) => ({
            id: row.id,
            unitId: row.unitId,
            weekday: row.weekday,
            starts: normalizeTimeHHMM(row.starts),
            ends: normalizeTimeHHMM(row.ends),
            slotMinutes: row.slotMinutes,
            capacity: row.capacity,
          }))
          .sort((a, b) =>
            a.weekday !== b.weekday
              ? a.weekday - b.weekday
              : a.starts.localeCompare(b.starts),
          );
      }

      const afterSnapshot = insertedRows.map((row) => ({
        weekday: row.weekday,
        starts: row.starts,
        ends: row.ends,
        slotMinutes: row.slotMinutes,
        capacity: row.capacity,
      }));

      await recordAudit(tx, {
        actor: { id: actorId, role: actorRole },
        action: "fulfillment.slot_rules_replace",
        entityType: "delivery_slot_rule",
        entityId: input.unitId,
        unitId: input.unitId,
        payload: {
          unitId: input.unitId,
          before: beforeSnapshot,
          after: afterSnapshot,
          warningCount: warnings.length,
        },
      });

      return ok({ rules: insertedRows, warnings });
    },
    { db },
  );

  if (isErr(txResult)) {
    return txResult;
  }

  invalidateTags([
    "settings",
    `settings:unit:${input.unitId}`,
    `fulfillment:unit:${input.unitId}`,
  ]);
  return txResult;
}

export { purgeExpiredFulfillmentCaches } from "./cache";
export {
  confirmDeliverySlotBooking,
  reacquireDeliverySlotBooking,
  releaseDeliverySlotBooking,
  rescheduleDeliverySlotBooking,
  reserveDeliverySlot,
} from "./booking";
