import { and, desc, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  refreshActiveCardCspOrigins,
  resetActiveCardCspSnapshotForTests,
} from "@/app/_composition/payments-csp";
import { UNITS } from "@/lib/data";
import { auditLog } from "@/lib/db/schema";
import { resetEnvCacheForTests } from "@/lib/env";
import { isErr, isOk } from "@/lib/result";
import type { Actor } from "@/modules/identity/queries";
import { hasProviderCredentials } from "@/modules/payments/queries";
import {
  replaceUnitHours,
  setSetting,
  setSettings,
  toggleUnitTemporarilyClosed,
} from "@/modules/settings/commands";
import {
  getSetting,
  getSettingWithMeta,
  getUnitHours,
  getUnitProfile,
} from "@/modules/settings/queries";
import { proxy } from "@/proxy";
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

    const initial = await getSettingWithMeta("payment.payAtStoreEnabled", {
      db: ctx.appDb,
    });
    expect(initial.value).toBe(true);
    expect(initial.version).toBe(0);

    const first = await setSetting(admin, "payment.payAtStoreEnabled", false, {
      expectedVersion: 0,
      db: ctx.appDb,
    });
    expect(isOk(first)).toBe(true);
    if (!isOk(first)) return;
    expect(first.value.version).toBe(1);
    expect(first.value.value).toBe(false);

    // Stale expectedVersion (0 instead of 1) must fail with VERSION_CONFLICT
    const stale = await setSetting(admin, "payment.payAtStoreEnabled", true, {
      expectedVersion: 0,
      db: ctx.appDb,
    });
    expect(isErr(stale)).toBe(true);
    if (isErr(stale)) {
      expect(stale.error.code).toBe("VERSION_CONFLICT");
    }

    // Current value remains false
    expect(
      await getSetting("payment.payAtStoreEnabled", { db: ctx.appDb }),
    ).toBe(false);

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
      key: "payment.payAtStoreEnabled",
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

  it("FIX-4: setSettings is atomic on 2nd-key version conflict (zero writes, zero audit_log)", async () => {
    const admin = makeStaffActor("admin", []);

    // Seed second key to version 1 so expectedVersion=0 on key 2 will conflict
    const seeded = await setSetting(admin, "payments.card.enabled", false, {
      expectedVersion: 0,
      db: ctx.appDb,
    });
    expect(isOk(seeded)).toBe(true);

    const auditsBefore = await ctx.appDb
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "settings.update"));

    const batchRes = await setSettings(
      admin,
      [
        { key: "payments.card.provider", value: "cielo", expectedVersion: 0 },
        { key: "payments.card.enabled", value: true, expectedVersion: 0 },
      ],
      { db: ctx.appDb },
    );

    expect(isErr(batchRes)).toBe(true);
    if (isErr(batchRes)) {
      expect(batchRes.error.code).toBe("VERSION_CONFLICT");
    }

    // Key 1 must NOT have been written either (still at default "pagbank", version 0)
    const providerMeta = await getSettingWithMeta("payments.card.provider", {
      db: ctx.appDb,
      fresh: true,
    });
    expect(providerMeta.value).toBe("pagbank");
    expect(providerMeta.version).toBe(0);

    const enabledMeta = await getSettingWithMeta("payments.card.enabled", {
      db: ctx.appDb,
      fresh: true,
    });
    expect(enabledMeta.value).toBe(false);
    expect(enabledMeta.version).toBe(1);

    const auditsAfter = await ctx.appDb
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "settings.update"));
    expect(auditsAfter).toHaveLength(auditsBefore.length);
  });

  it("FIX-4: setSettings commits all keys with 1 audit_log per key (no PII) and rejects unauthorized actors atomically", async () => {
    const admin = makeStaffActor("admin", []);
    const attendant = makeStaffActor("attendant", []);
    const unitRow = await makeUnitWithProfile(ctx, { slug: "fix4-auth-unit" });

    // Unauthorized actor on any key -> zero writes, zero audit
    const denied = await setSettings(
      attendant,
      [
        { key: "payments.card.provider", value: "cielo", expectedVersion: 0 },
        { key: "payments.card.enabled", value: true, expectedVersion: 0 },
      ],
      { db: ctx.appDb },
    );
    expect(isErr(denied)).toBe(true);
    if (isErr(denied)) {
      expect(denied.error.code).toBe("FORBIDDEN");
    }
    expect(
      await ctx.appDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "settings.update")),
    ).toHaveLength(0);

    // Authorized multi-key write including a PII key (orders.notifyEmails)
    const okRes = await setSettings(
      admin,
      [
        { key: "payments.card.provider", value: "cielo", expectedVersion: 0 },
        { key: "payments.card.maxInstallments", value: 6, expectedVersion: 0 },
        {
          key: "orders.notifyEmails",
          value: ["alerta@example.test"],
          unitId: unitRow.id,
          expectedVersion: 0,
        },
      ],
      { db: ctx.appDb },
    );
    expect(isOk(okRes)).toBe(true);
    if (!isOk(okRes)) return;
    expect(okRes.value).toHaveLength(3);

    expect(
      await getSetting("payments.card.provider", { db: ctx.appDb, fresh: true }),
    ).toBe("cielo");
    expect(
      await getSetting("payments.card.maxInstallments", {
        db: ctx.appDb,
        fresh: true,
      }),
    ).toBe(6);

    const audits = await ctx.appDb
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "settings.update"));
    expect(audits).toHaveLength(3);
    expect(JSON.stringify(audits)).not.toContain("alerta@example.test");
  });

  it("FIX-4: concurrent setSettings on the same keys lets exactly one win with zero mixed state", async () => {
    const admin = makeStaffActor("admin", []);

    const [resA, resB] = await Promise.all([
      setSettings(
        admin,
        [
          { key: "payments.card.provider", value: "cielo", expectedVersion: 0 },
          { key: "payments.card.maxInstallments", value: 4, expectedVersion: 0 },
        ],
        { db: ctx.appDb },
      ),
      setSettings(
        admin,
        [
          { key: "payments.card.provider", value: "pagbank", expectedVersion: 0 },
          { key: "payments.card.maxInstallments", value: 6, expectedVersion: 0 },
        ],
        { db: ctx.appDb },
      ),
    ]);

    const okCount = [resA, resB].filter((r) => isOk(r)).length;
    const conflictCount = [resA, resB].filter(
      (r) => isErr(r) && r.error.code === "VERSION_CONFLICT",
    ).length;
    expect(okCount).toBe(1);
    expect(conflictCount).toBe(1);

    const provider = await getSetting("payments.card.provider", {
      db: ctx.appDb,
      fresh: true,
    });
    const maxInstallments = await getSetting("payments.card.maxInstallments", {
      db: ctx.appDb,
      fresh: true,
    });

    // Must match one complete winner — never mixed (e.g. cielo + 6 or pagbank + 4)
    expect(
      (provider === "cielo" && maxInstallments === 4) ||
        (provider === "pagbank" && maxInstallments === 6),
    ).toBe(true);
  });

  it("FIX-4: regression — fake provider is rejected in production and missing credentials block enable", async () => {
    const admin = makeStaffActor("admin", []);
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      resetEnvCacheForTests();
      const res = await setSettings(
        admin,
        [{ key: "payments.card.provider", value: "fake", expectedVersion: 0 }],
        { db: ctx.appDb },
      );
      expect(isErr(res)).toBe(true);
      if (isErr(res)) {
        expect(res.error.code).toBe("VALIDATION_ERROR");
      }
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      resetEnvCacheForTests();
    }

    // Missing Cielo credentials -> hasProviderCredentials("cielo") returns false
    expect(
      hasProviderCredentials("cielo", {
        CIELO_MERCHANT_ID: "",
        CIELO_MERCHANT_KEY: "",
      }),
    ).toBe(false);
  });

  it("FIX-4 (P2): setSettings preserves store.enabled readiness guard and rolls back the entire batch when readiness fails", async () => {
    const admin = makeStaffActor("admin", []);

    const res = await setSettings(
      admin,
      [
        {
          key: "store.noticeBanner",
          value: "Aviso que não deve ser gravado",
          expectedVersion: 0,
        },
        {
          key: "store.enabled",
          value: true,
          expectedVersion: 0,
        },
      ],
      { db: ctx.appDb },
    );

    expect(isErr(res)).toBe(true);
    if (isErr(res)) {
      expect(res.error.code).toBe("VALIDATION_ERROR");
      expect(res.error.message).toContain("Não é possível ligar a loja online");
    }

    // Entire batch must have rolled back: neither store.noticeBanner nor store.enabled was written
    expect(
      await getSetting("store.noticeBanner", { db: ctx.appDb, fresh: true }),
    ).toBeNull();
    expect(
      await getSetting("store.enabled", { db: ctx.appDb, fresh: true }),
    ).toBe(false);
    expect(
      await ctx.appDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "settings.update")),
    ).toHaveLength(0);
  });

  it("FIX-1 (ii): switching payments.card.provider fake->cielo and payments.card.enabled with force refresh updates proxy() immediately without waiting 30s TTL", async () => {
    const admin = makeStaffActor("admin", []);
    const fixedNow = Date.parse("2026-07-15T14:00:00.000Z");
    const cieloEnv = {
      CIELO_ENV: "sandbox",
      CIELO_SOP_PROVIDER: "braspag",
    };

    resetActiveCardCspSnapshotForTests();

    const readCsp = (path: string) => {
      const headers = proxy(new NextRequest(`http://127.0.0.1:3000${path}`)).headers;
      return (
        headers.get("Content-Security-Policy") ??
        headers.get("Content-Security-Policy-Report-Only") ??
        ""
      );
    };

    // Warm snapshot while card is disabled
    await refreshActiveCardCspOrigins({ nowMs: fixedNow, env: cieloEnv });
    const beforeCsp = readCsp("/pagar/fix1-order");
    expect(beforeCsp).toContain("connect-src 'self';");
    expect(beforeCsp).not.toContain("pagador.com.br");

    // Admin enables Cielo card atomically + force refreshes snapshot (same flow as savePaymentSettingsAction)
    const enableRes = await setSettings(
      admin,
      [
        { key: "payments.card.provider", value: "cielo", expectedVersion: 0 },
        { key: "payments.card.enabled", value: true, expectedVersion: 0 },
      ],
      { db: ctx.appDb },
    );
    expect(isOk(enableRes)).toBe(true);

    // Immediately force-refresh within the 30s TTL window
    await refreshActiveCardCspOrigins({
      force: true,
      nowMs: fixedNow + 1_000,
      env: cieloEnv,
    });

    const enabledCsp = readCsp("/pagar/fix1-order");
    expect(enabledCsp).toContain(
      "connect-src 'self' https://transactionsandbox.pagador.com.br;",
    );

    // Non-/pagar route remains clean
    const checkoutCsp = readCsp("/checkout");
    expect(checkoutCsp).toContain("connect-src 'self';");
    expect(checkoutCsp).not.toContain("pagador.com.br");

    // Admin disables card -> force refresh removes origin immediately
    const disableRes = await setSettings(
      admin,
      [{ key: "payments.card.enabled", value: false, expectedVersion: 1 }],
      { db: ctx.appDb },
    );
    expect(isOk(disableRes)).toBe(true);

    await refreshActiveCardCspOrigins({
      force: true,
      nowMs: fixedNow + 2_000,
      env: cieloEnv,
    });

    const disabledCsp = readCsp("/pagar/fix1-order");
    expect(disabledCsp).toContain("connect-src 'self';");
    expect(disabledCsp).not.toContain("pagador.com.br");
  });

  it("FX3: persists privacy.cpfRetentionDays, reads fresh, audits without PII, enforces bounds and settings.legal_manage", async () => {
    const admin = makeStaffActor("admin", []);
    const manager = makeStaffActor("manager", []);

    // Non-legal role is denied
    const denied = await setSetting(manager, "privacy.cpfRetentionDays", 60, {
      db: ctx.appDb,
    });
    expect(isErr(denied)).toBe(true);
    if (isErr(denied)) {
      expect(denied.error.code).toBe("FORBIDDEN");
    }

    // Out-of-bounds values rejected
    const tooLow = await setSetting(admin, "privacy.cpfRetentionDays", 0, {
      db: ctx.appDb,
    });
    expect(isErr(tooLow)).toBe(true);
    const tooHigh = await setSetting(admin, "privacy.cpfRetentionDays", 3651, {
      db: ctx.appDb,
    });
    expect(isErr(tooHigh)).toBe(true);

    // Valid update persists and is read with fresh: true
    const updated = await setSetting(admin, "privacy.cpfRetentionDays", 90, {
      expectedVersion: 0,
      db: ctx.appDb,
    });
    expect(isOk(updated)).toBe(true);

    const freshValue = await getSetting("privacy.cpfRetentionDays", {
      fresh: true,
      db: ctx.appDb,
    });
    expect(freshValue).toBe(90);

    // Audit log records change without PII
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
      key: "privacy.cpfRetentionDays",
      scope: "global",
      versionBefore: 0,
      versionAfter: 1,
      before: 30,
      after: 90,
    });
  });
});
