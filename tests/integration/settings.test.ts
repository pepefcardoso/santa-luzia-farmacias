import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UNITS } from "@/lib/data";
import { auditLog } from "@/lib/db/schema";
import { isErr, isOk } from "@/lib/result";
import type { Actor } from "@/modules/identity/queries";
import {
  replaceUnitHours,
  setSetting,
  toggleUnitTemporarilyClosed,
} from "@/modules/settings/commands";
import {
  getSetting,
  getSettingWithMeta,
  getUnitHours,
  getUnitProfile,
} from "@/modules/settings/queries";
import {
  getSeededUnit,
  makeUnit,
  makeUnitWithProfile,
  resetDatabase,
} from "./helpers";
import {
  setupIntegrationDb,
  type IntegrationDbContext,
} from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaffActor(
  role: "attendant" | "pharmacist" | "manager" | "admin",
  unitIds: string[],
): Actor {
  return {
    realm: "staff",
    id: `staff-${role}-test`,
    name: `Test ${role}`,
    email: `${role}@example.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

describe.skipIf(!hasDatabase)("F2-01: settings, units, hours, and audit", () => {
  let ctx: IntegrationDbContext;

  beforeAll(async () => {
    ctx = await setupIntegrationDb();
  });

  afterAll(async () => {
    await ctx.cleanup();
  });

  beforeEach(async () => {
    await resetDatabase(ctx);
  });

  it("F2-01 AC-8: seeded unit_profile and unit_hours match lib/data.ts without seeding email", async () => {
    const km60Unit = await getSeededUnit(ctx, "km60");
    const morrotesUnit = await getSeededUnit(ctx, "morrotes");

    const km60Profile = await getUnitProfile(km60Unit.id, { db: ctx.appDb });
    const morrotesProfile = await getUnitProfile(morrotesUnit.id, {
      db: ctx.appDb,
    });

    const km60Ref = UNITS[1];
    const morrotesRef = UNITS[2];

    expect(km60Profile).not.toBeNull();
    expect(km60Profile?.phone).toBe(km60Ref.phone);
    expect(km60Profile?.whatsapp).toBe(km60Ref.phone);
    expect(km60Profile?.cep).toBe(km60Ref.cep);
    expect(km60Profile?.email).toBeNull();

    expect(morrotesProfile).not.toBeNull();
    expect(morrotesProfile?.phone).toBe(morrotesRef.phone);
    expect(morrotesProfile?.whatsapp).toBe(morrotesRef.phone);
    expect(morrotesProfile?.cep).toBe(morrotesRef.cep);
    expect(morrotesProfile?.email).toBeNull();

    const km60Hours = await getUnitHours(km60Unit.id, { db: ctx.appDb });
    const morrotesHours = await getUnitHours(morrotesUnit.id, {
      db: ctx.appDb,
    });

    // KM 60: Mon-Sat (6 days) x 2 intervals = 12 rows; Sunday closed (0 rows)
    expect(km60Hours).toHaveLength(12);
    expect(km60Hours.filter((h) => h.weekday === 0)).toHaveLength(0);
    expect(km60Hours.filter((h) => h.weekday === 6)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ weekday: 6, opens: "08:00", closes: "12:00" }),
        expect.objectContaining({ weekday: 6, opens: "13:30", closes: "20:00" }),
      ]),
    );

    // Morrotes: Mon-Fri (5 days) x 2 intervals + Sat 08:00-12:00 = 11 rows
    expect(morrotesHours).toHaveLength(11);
    expect(morrotesHours.filter((h) => h.weekday === 6)).toEqual([
      expect.objectContaining({ weekday: 6, opens: "08:00", closes: "12:00" }),
    ]);
  });

  it("F2-01 AC-2: setSetting enforces optimistic locking and records before/after in audit_log", async () => {
    const admin = makeStaffActor("admin", []);

    const initial = await getSettingWithMeta("payment.pixEnabled", {
      db: ctx.appDb,
    });
    expect(initial.value).toBe(true);
    expect(initial.version).toBe(0);

    const first = await setSetting(admin, "payment.pixEnabled", false, {
      expectedVersion: 0,
      db: ctx.appDb,
    });
    expect(isOk(first)).toBe(true);
    if (!isOk(first)) return;
    expect(first.value.version).toBe(1);
    expect(first.value.value).toBe(false);

    // Stale expectedVersion (0 instead of 1) must fail with VERSION_CONFLICT
    const stale = await setSetting(admin, "payment.pixEnabled", true, {
      expectedVersion: 0,
      db: ctx.appDb,
    });
    expect(isErr(stale)).toBe(true);
    if (isErr(stale)) {
      expect(stale.error.code).toBe("VERSION_CONFLICT");
    }

    // Current value remains false
    expect(await getSetting("payment.pixEnabled", { db: ctx.appDb })).toBe(
      false,
    );

    // Audit log recorded before: true, after: false
    const [audit] = await ctx.appDb
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, "settings.update"),
          eq(auditLog.entityType, "app_setting"),
        ),
      )
      .orderBy(desc(auditLog.createdAt))
      .limit(1);

    expect(audit?.payload).toMatchObject({
      key: "payment.pixEnabled",
      scope: "global",
      versionBefore: 0,
      versionAfter: 1,
      before: true,
      after: false,
    });
  });

  it("F2-01 AC-3: enforces role and unit authorization for settings and kill switch", async () => {
    const unitA = await makeUnitWithProfile(ctx, { slug: "test-unit-a" });
    const unitB = await makeUnitWithProfile(ctx, { slug: "test-unit-b" });

    const attendantA = makeStaffActor("attendant", [unitA.id]);
    const managerA = makeStaffActor("manager", [unitA.id]);

    // Attendant cannot toggle store.enabled or checkout.enabled
    const attStore = await setSetting(attendantA, "store.enabled", true, {
      db: ctx.appDb,
    });
    expect(isErr(attStore) && attStore.error.code === "FORBIDDEN").toBe(true);

    const attCheckout = await setSetting(
      attendantA,
      "checkout.enabled",
      true,
      { unitId: unitA.id, db: ctx.appDb },
    );
    expect(isErr(attCheckout) && attCheckout.error.code === "FORBIDDEN").toBe(
      true,
    );

    // Manager cannot toggle store.enabled (admin only)
    const mgrStore = await setSetting(managerA, "store.enabled", true, {
      db: ctx.appDb,
    });
    expect(isErr(mgrStore) && mgrStore.error.code === "FORBIDDEN").toBe(true);

    // Manager CAN toggle checkout.enabled on own unit (unitA), NOT on unitB
    const mgrOwnCheckout = await setSetting(
      managerA,
      "checkout.enabled",
      true,
      { unitId: unitA.id, db: ctx.appDb },
    );
    expect(isOk(mgrOwnCheckout)).toBe(true);

    const mgrOtherCheckout = await setSetting(
      managerA,
      "checkout.enabled",
      true,
      { unitId: unitB.id, db: ctx.appDb },
    );
    expect(
      isErr(mgrOtherCheckout) && mgrOtherCheckout.error.code === "FORBIDDEN",
    ).toBe(true);

    // Attendant CAN toggle kill switch on own unit, NOT on other unit
    const attKillOwn = await toggleUnitTemporarilyClosed(
      attendantA,
      { unitId: unitA.id, temporarilyClosed: true, reason: "Sem energia" },
      { db: ctx.appDb },
    );
    expect(isOk(attKillOwn)).toBe(true);

    const attKillOther = await toggleUnitTemporarilyClosed(
      attendantA,
      { unitId: unitB.id, temporarilyClosed: true },
      { db: ctx.appDb },
    );
    expect(
      isErr(attKillOther) && attKillOther.error.code === "FORBIDDEN",
    ).toBe(true);
  });

  it("F2-01 AC-6: sensitive setting masks before/after values in audit_log", async () => {
    const admin = makeStaffActor("admin", []);
    const secretUrl = "https://hooks.internal.example.test/alerts/xyz987";

    const res = await setSetting(
      admin,
      "notifications.webhookUrl",
      secretUrl,
      { db: ctx.appDb },
    );
    expect(isOk(res)).toBe(true);

    const [audit] = await ctx.appDb
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "settings.update"))
      .orderBy(desc(auditLog.createdAt))
      .limit(1);

    expect(audit?.payload).toMatchObject({
      key: "notifications.webhookUrl",
      before: "[REDACTED]",
      after: "[REDACTED]",
    });
    expect(JSON.stringify(audit?.payload)).not.toContain("xyz987");
  });

  it("F2-01 AC-7: replaceUnitHours rejects overlapping intervals on the same day", async () => {
    const synthetic = await makeUnit(ctx, { slug: "hours-test-unit" });
    const admin = makeStaffActor("admin", []);

    const bad = await replaceUnitHours(
      admin,
      {
        unitId: synthetic.id,
        intervals: [
          { weekday: 1, opens: "08:00", closes: "12:00" },
          { weekday: 1, opens: "11:00", closes: "18:00" },
        ],
      },
      { db: ctx.appDb },
    );
    expect(isErr(bad)).toBe(true);
    if (isErr(bad)) {
      expect(bad.error.code).toBe("VALIDATION_ERROR");
    }

    const good = await replaceUnitHours(
      admin,
      {
        unitId: synthetic.id,
        intervals: [
          { weekday: 1, opens: "08:00", closes: "12:00" },
          { weekday: 1, opens: "13:30", closes: "19:00" },
        ],
      },
      { db: ctx.appDb },
    );
    expect(isOk(good)).toBe(true);
    if (isOk(good)) {
      expect(good.value).toHaveLength(2);
    }
  });

  it("F2-01 AC-9: pii settings (orders.notifyEmails, store.legal.dpoEmail) persist without SensitivePayloadError and omit values from audit_log", async () => {
    const synthetic = await makeUnitWithProfile(ctx, {
      slug: "pii-test-unit",
    });
    const admin = makeStaffActor("admin", []);

    const notifyRes = await setSetting(
      admin,
      "orders.notifyEmails",
      ["balcao.teste@example.test", "gerente@example.test"],
      { unitId: synthetic.id, db: ctx.appDb },
    );
    expect(isOk(notifyRes)).toBe(true);

    const savedEmails = await getSetting("orders.notifyEmails", {
      unitId: synthetic.id,
      db: ctx.appDb,
    });
    expect(savedEmails).toEqual([
      "balcao.teste@example.test",
      "gerente@example.test",
    ]);

    const [audit] = await ctx.appDb
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "settings.update"))
      .orderBy(desc(auditLog.createdAt))
      .limit(1);

    expect(audit?.payload).toEqual({
      key: "orders.notifyEmails",
      scope: "unit",
      versionBefore: 0,
      versionAfter: 1,
      changed: true,
    });
    expect(JSON.stringify(audit?.payload)).not.toContain("@example.test");
  });

  it("F2-01 AC-10: toggleUnitTemporarilyClosed(true) is reflected immediately by fresh reads and never throws outside Server Actions", async () => {
    const synthetic = await makeUnitWithProfile(ctx, {
      slug: "killswitch-fresh-unit",
    });
    const attendant = makeStaffActor("attendant", [synthetic.id]);

    expect(
      await getSetting("unit.temporarilyClosed", {
        unitId: synthetic.id,
        fresh: true,
        db: ctx.appDb,
      }),
    ).toBe(false);

    const closed = await toggleUnitTemporarilyClosed(
      attendant,
      { unitId: synthetic.id, temporarilyClosed: true, reason: "Manutenção" },
      { db: ctx.appDb },
    );
    expect(isOk(closed)).toBe(true);

    const freshValue = await getSetting("unit.temporarilyClosed", {
      unitId: synthetic.id,
      fresh: true,
      db: ctx.appDb,
    });
    expect(freshValue).toBe(true);

    const freshMeta = await getSettingWithMeta("unit.temporarilyClosed", {
      unitId: synthetic.id,
      fresh: true,
      db: ctx.appDb,
    });
    expect(freshMeta.value).toBe(true);
    expect(freshMeta.version).toBe(1);
  });
});
