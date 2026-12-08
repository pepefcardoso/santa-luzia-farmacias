import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog } from "@/lib/db/schema";
import { isErr, isOk } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import {
  replaceDeliveryFeeBands,
  replaceDeliverySlotRules,
} from "@/modules/fulfillment/commands";
import {
  listDeliveryFeeBands,
  listDeliverySlotRules,
} from "@/modules/fulfillment/queries";
import type { Actor } from "@/modules/identity/queries";
import { setSetting, setSettingsBatch } from "@/modules/settings/commands";
import { getSetting } from "@/modules/settings/queries";
import { getSeededUnit, resetDatabase } from "./helpers";
import { expectForbidden } from "./idor";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaffActor(
  role: "attendant" | "pharmacist" | "manager" | "admin",
  unitIds: string[],
  idSuffix: string = role,
): Extract<Actor, { realm: "staff" }> {
  return {
    realm: "staff",
    id: `staff-${idSuffix}-test`,
    name: `Test ${role}`,
    email: `${idSuffix}@example.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

describe.skipIf(!hasDatabase)(
  "F3d-01: delivery configuration, fee bands, slot rules, RBAC/IDOR, and audit (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    const fixedClock = createFixedClock("2026-12-08T15:00:00.000Z");

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    it("F3d-01 AC-1: rejects overlapping, decreasing, and gapped fee bands in command and enforces DB CHECK/UNIQUE constraints", async () => {
      const km60 = await getSeededUnit(ctx, "km60");
      const manager = makeStaffActor("manager", [km60.id], "mgr-km60");

      const setMax = await setSetting(manager, "delivery.maxDistanceM", 5000, {
        unitId: km60.id,
        expectedVersion: 0,
        db: ctx.appDb,
      });
      expect(isOk(setMax)).toBe(true);

      // Overlapping
      const overlap = await replaceDeliveryFeeBands(
        manager,
        {
          unitId: km60.id,
          bands: [
            { maxDistanceM: 2000, feeCents: 500 },
            { maxDistanceM: 2000, feeCents: 800 },
            { maxDistanceM: 5000, feeCents: 1000 },
          ],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isErr(overlap)).toBe(true);

      // Decreasing
      const decreasing = await replaceDeliveryFeeBands(
        manager,
        {
          unitId: km60.id,
          bands: [
            { maxDistanceM: 4000, feeCents: 800 },
            { maxDistanceM: 2000, feeCents: 500 },
            { maxDistanceM: 5000, feeCents: 1000 },
          ],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isErr(decreasing)).toBe(true);

      // Gap (does not reach maxDistanceM = 5000)
      const gap = await replaceDeliveryFeeBands(
        manager,
        {
          unitId: km60.id,
          bands: [
            { maxDistanceM: 2000, feeCents: 500 },
            { maxDistanceM: 4000, feeCents: 900 },
          ],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isErr(gap)).toBe(true);

      // Valid case accepted and returned ordered by sort
      const valid = await replaceDeliveryFeeBands(
        manager,
        {
          unitId: km60.id,
          bands: [
            { maxDistanceM: 2000, feeCents: 500, sort: 0 },
            { maxDistanceM: 5000, feeCents: 1000, sort: 1 },
          ],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isOk(valid)).toBe(true);
      if (isOk(valid)) {
        expect(valid.value.map((b) => [b.sort, b.maxDistanceM, b.feeCents])).toEqual([
          [0, 2000, 500],
          [1, 5000, 1000],
        ]);
      }

      // DB CHECK & UNIQUE constraints reject invalid direct inserts
      await expect(
        ctx.appPool.query(
          `INSERT INTO "delivery_fee_band" ("unit_id", "max_distance_m", "fee_cents", "sort")
           VALUES ($1, 0, 500, 10)`,
          [km60.id],
        ),
      ).rejects.toThrow(/delivery_fee_band_max_distance_positive_chk/);

      await expect(
        ctx.appPool.query(
          `INSERT INTO "delivery_fee_band" ("unit_id", "max_distance_m", "fee_cents", "sort")
           VALUES ($1, 3000, -1, 10)`,
          [km60.id],
        ),
      ).rejects.toThrow(/delivery_fee_band_fee_non_negative_chk/);

      await expect(
        ctx.appPool.query(
          `INSERT INTO "delivery_fee_band" ("unit_id", "max_distance_m", "fee_cents", "sort")
           VALUES ($1, 3000, 700, 0)`,
          [km60.id],
        ),
      ).rejects.toThrow(/delivery_fee_band_unit_sort_uniq/);

      await expect(
        ctx.appPool.query(
          `INSERT INTO "delivery_fee_band" ("unit_id", "max_distance_m", "fee_cents", "sort")
           VALUES ($1, 2000, 700, 9)`,
          [km60.id],
        ),
      ).rejects.toThrow(/delivery_fee_band_unit_max_distance_uniq/);

      await expect(
        ctx.appPool.query(
          `INSERT INTO "delivery_slot_rule" ("unit_id", "weekday", "starts", "ends", "slot_minutes", "capacity")
           VALUES ($1, 1, '10:00', '12:00', 60, 0)`,
          [km60.id],
        ),
      ).rejects.toThrow(/delivery_slot_rule_capacity_min_one_chk/);

      await expect(
        ctx.appPool.query(
          `INSERT INTO "delivery_slot_rule" ("unit_id", "weekday", "starts", "ends", "slot_minutes", "capacity")
           VALUES ($1, 1, '14:00', '12:00', 60, 2)`,
          [km60.id],
        ),
      ).rejects.toThrow(/delivery_slot_rule_starts_before_ends_chk/);
    });

    it("F3d-01 AC-5: denies attendant, prevents cross-unit manager IDOR, allows admin, and restricts allowedIbgeCodes to admin", async () => {
      const km60 = await getSeededUnit(ctx, "km60");
      const morrotes = await getSeededUnit(ctx, "morrotes");

      const attendantKm60 = makeStaffActor("attendant", [km60.id], "att-km60");
      const managerKm60 = makeStaffActor("manager", [km60.id], "mgr-km60");
      const managerMorrotes = makeStaffActor("manager", [morrotes.id], "mgr-morrotes");
      const admin = makeStaffActor("admin", [], "admin-1");

      // Setup valid maxDistanceM on km60 via admin
      expect(
        isOk(
          await setSetting(admin, "delivery.maxDistanceM", 5000, {
            unitId: km60.id,
            expectedVersion: 0,
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);

      // IDOR & RBAC on reads and writes targeting km60
      await expectForbidden(
        (actor) => listDeliveryFeeBands(actor, km60.id, { db: ctx.appDb }),
        [attendantKm60, managerMorrotes],
      );

      await expectForbidden(
        (actor) => listDeliverySlotRules(actor, km60.id, { db: ctx.appDb }),
        [attendantKm60, managerMorrotes],
      );

      await expectForbidden(
        (actor) =>
          replaceDeliveryFeeBands(
            actor,
            {
              unitId: km60.id,
              bands: [{ maxDistanceM: 5000, feeCents: 800 }],
            },
            { db: ctx.appDb, clock: fixedClock },
          ),
        [attendantKm60, managerMorrotes],
      );

      await expectForbidden(
        (actor) =>
          replaceDeliverySlotRules(
            actor,
            {
              unitId: km60.id,
              rules: [
                {
                  weekday: 1,
                  starts: "09:00",
                  ends: "12:00",
                  slotMinutes: 60,
                  capacity: 2,
                },
              ],
            },
            { db: ctx.appDb, clock: fixedClock },
          ),
        [attendantKm60, managerMorrotes],
      );

      await expectForbidden(
        (actor) =>
          setSetting(actor, "delivery.enabled", true, {
            unitId: km60.id,
            expectedVersion: 0,
            db: ctx.appDb,
          }),
        [attendantKm60, managerMorrotes],
      );

      // delivery.allowedIbgeCodes is admin-only
      await expectForbidden(
        (actor) =>
          setSetting(actor, "delivery.allowedIbgeCodes", ["4218707"], {
            expectedVersion: 0,
            db: ctx.appDb,
          }),
        [attendantKm60, managerKm60, managerMorrotes],
      );

      // Admin succeeds on allowedIbgeCodes and on any unit
      const ibgeRes = await setSetting(
        admin,
        "delivery.allowedIbgeCodes",
        ["4218707", "4203709"],
        { expectedVersion: 0, db: ctx.appDb },
      );
      expect(isOk(ibgeRes)).toBe(true);
      expect(
        await getSetting("delivery.allowedIbgeCodes", {
          db: ctx.appDb,
          fresh: true,
        }),
      ).toEqual(["4218707", "4203709"]);

      // Own-unit manager succeeds on km60
      const ownMgrSave = await replaceDeliveryFeeBands(
        managerKm60,
        {
          unitId: km60.id,
          bands: [{ maxDistanceM: 5000, feeCents: 900 }],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isOk(ownMgrSave)).toBe(true);
    });

    it("F3d-01 AC-6: records audit_log with before/after and actor without PII, replaces atomically, and warns on out-of-hours slot rules", async () => {
      const km60 = await getSeededUnit(ctx, "km60");
      const manager = makeStaffActor("manager", [km60.id], "mgr-audit");

      expect(
        isOk(
          await setSetting(manager, "delivery.maxDistanceM", 6000, {
            unitId: km60.id,
            expectedVersion: 0,
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);

      // Initial fee bands
      const firstBands = await replaceDeliveryFeeBands(
        manager,
        {
          unitId: km60.id,
          bands: [
            { maxDistanceM: 3000, feeCents: 500, sort: 0 },
            { maxDistanceM: 6000, feeCents: 1000, sort: 1 },
          ],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isOk(firstBands)).toBe(true);

      // Failed replacement leaves existing bands intact (atomicity)
      const failedReplace = await replaceDeliveryFeeBands(
        manager,
        {
          unitId: km60.id,
          bands: [{ maxDistanceM: 4000, feeCents: 700, sort: 0 }], // gap < 6000
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isErr(failedReplace)).toBe(true);

      const afterFailedRead = await listDeliveryFeeBands(manager, km60.id, {
        db: ctx.appDb,
      });
      expect(isOk(afterFailedRead)).toBe(true);
      if (isOk(afterFailedRead)) {
        expect(afterFailedRead.value).toHaveLength(2);
      }

      // Valid replacement updates atomically and writes before/after to audit_log
      const secondBands = await replaceDeliveryFeeBands(
        manager,
        {
          unitId: km60.id,
          bands: [
            { maxDistanceM: 2000, feeCents: 400, sort: 0 },
            { maxDistanceM: 4000, feeCents: 750, sort: 1 },
            { maxDistanceM: 6000, feeCents: 1200, sort: 2 },
          ],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isOk(secondBands)).toBe(true);

      const bandAudits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, "fulfillment.fee_bands_replace"),
            eq(auditLog.unitId, km60.id),
          ),
        )
        .orderBy(desc(auditLog.createdAt));

      expect(bandAudits.length).toBeGreaterThanOrEqual(2);
      const latestBandAudit = bandAudits[0]!;
      expect(latestBandAudit.actorId).toBe(manager.id);
      expect(latestBandAudit.actorRole).toBe("manager");
      const bandPayload = latestBandAudit.payload as {
        before: unknown[];
        after: unknown[];
      };
      expect(bandPayload.before).toHaveLength(2);
      expect(bandPayload.after).toHaveLength(3);
      expect(JSON.stringify(bandPayload)).not.toContain("@");

      // Slot rule outside KM 60 Sunday hours succeeds with non-blocking warning + audit_log
      const slotRes = await replaceDeliverySlotRules(
        manager,
        {
          unitId: km60.id,
          rules: [
            {
              weekday: 1,
              starts: "08:00",
              ends: "12:00",
              slotMinutes: 60,
              capacity: 3,
            },
            {
              weekday: 0, // Sunday: KM 60 is closed -> warning, not error
              starts: "09:00",
              ends: "11:00",
              slotMinutes: 60,
              capacity: 2,
            },
          ],
        },
        { db: ctx.appDb, clock: fixedClock },
      );
      expect(isOk(slotRes)).toBe(true);
      if (isOk(slotRes)) {
        expect(slotRes.value.rules).toHaveLength(2);
        expect(slotRes.value.warnings).toHaveLength(1);
        expect(slotRes.value.warnings[0]).toMatch(/Domingo/);
      }

      const slotAudits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, "fulfillment.slot_rules_replace"),
            eq(auditLog.unitId, km60.id),
          ),
        )
        .orderBy(desc(auditLog.createdAt));
      expect(slotAudits).toHaveLength(1);
      expect(slotAudits[0]!.actorId).toBe(manager.id);
      const slotPayload = slotAudits[0]!.payload as {
        before: unknown[];
        after: unknown[];
        warningCount: number;
      };
      expect(slotPayload.before).toHaveLength(0);
      expect(slotPayload.after).toHaveLength(2);
      expect(slotPayload.warningCount).toBe(1);
    });

    it("F3d-01: setSettingsBatch rolls back all delivery settings atomically on version conflict", async () => {
      const km60 = await getSeededUnit(ctx, "km60");
      const manager = makeStaffActor("manager", [km60.id], "mgr-batch");

      // Another actor updates delivery.cutoffMinutes to version 1 after form load
      expect(
        isOk(
          await setSetting(manager, "delivery.cutoffMinutes", 45, {
            unitId: km60.id,
            expectedVersion: 0,
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);

      // Batch tries to flip delivery.enabled = true and set other keys, but has stale version 0 for cutoffMinutes
      const batchRes = await setSettingsBatch(
        manager,
        [
          {
            key: "delivery.enabled",
            value: true,
            unitId: km60.id,
            expectedVersion: 0,
          },
          {
            key: "delivery.maxDistanceM",
            value: 5000,
            unitId: km60.id,
            expectedVersion: 0,
          },
          {
            key: "delivery.cutoffMinutes",
            value: 60,
            unitId: km60.id,
            expectedVersion: 0, // stale!
          },
        ],
        { db: ctx.appDb },
      );

      expect(isErr(batchRes)).toBe(true);
      if (isErr(batchRes)) {
        expect(batchRes.error.code).toBe("VERSION_CONFLICT");
      }

      // Earlier settings in the batch MUST NOT have committed
      expect(
        await getSetting("delivery.enabled", {
          unitId: km60.id,
          db: ctx.appDb,
          fresh: true,
        }),
      ).toBe(false);
      expect(
        await getSetting("delivery.maxDistanceM", {
          unitId: km60.id,
          db: ctx.appDb,
          fresh: true,
        }),
      ).toBe(0);
      expect(
        await getSetting("delivery.cutoffMinutes", {
          unitId: km60.id,
          db: ctx.appDb,
          fresh: true,
        }),
      ).toBe(45);
    });
  },
);
