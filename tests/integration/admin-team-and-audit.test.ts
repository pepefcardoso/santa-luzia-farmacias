import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordAudit } from "@/lib/db/audit";
import { isErr, isOk } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import { listAuditLogs } from "@/modules/audit/queries";
import {
  acceptStaffInvitation,
  createStaffInvitation,
  deactivateStaffUser,
  updateStaffRoleAndUnits,
} from "@/modules/identity/commands";
import {
  resolveActiveAdminUnit,
  type Actor,
} from "@/modules/identity/queries";
import { staffSession } from "@/modules/identity/schema";
import { createStaffAuth } from "@/modules/identity/staff-auth";
import { getSeededUnit, resetDatabase } from "./helpers";
import { expectForbidden } from "./idor";
import { type IntegrationDbContext, setupIntegrationDb } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_STAFF_SECRET =
  "test_staff_auth_secret_minimum_32_characters_long_02";

describe.skipIf(!hasDatabase)(
  "F1-07: unit switcher revalidation, staff management rules, and audit IDOR (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    afterAll(async () => {
      if (ctx) {
        await ctx.cleanup();
      }
    });

    it("F1-07 AC-2: forged sl_admin_unit cookie with unauthorized unit or 'all' is ignored", async () => {
      const km60 = await getSeededUnit(ctx, "km60");
      const morrotes = await getSeededUnit(ctx, "morrotes");

      const managerKm60 = {
        realm: "staff" as const,
        id: "mgr-km60",
        name: "Gerente KM60",
        email: "mgr@example.test",
        role: "manager" as const,
        unitIds: [km60.id],
        isAdmin: false,
      };

      // Forged cookie pointing to Morrotes (unauthorized) -> falls back to km60
      const forgedUnit = await resolveActiveAdminUnit(managerKm60, {
        cookieValue: morrotes.id,
        db: ctx.appDb,
      });
      expect(forgedUnit.activeUnitId).toBe(km60.id);
      expect(forgedUnit.canViewAllUnits).toBe(false);

      // Forged cookie "all" for non-admin -> falls back to km60
      const forgedAll = await resolveActiveAdminUnit(managerKm60, {
        cookieValue: "all",
        db: ctx.appDb,
      });
      expect(forgedAll.activeUnitId).toBe(km60.id);

      // Admin can view "all" (null) or any valid unit, ignores garbage UUID
      const admin = {
        realm: "staff" as const,
        id: "adm-1",
        name: "Admin",
        email: "adm@example.test",
        role: "admin" as const,
        unitIds: [],
        isAdmin: true,
      };
      const adminAll = await resolveActiveAdminUnit(admin, {
        cookieValue: "all",
        db: ctx.appDb,
      });
      expect(adminAll.activeUnitId).toBeNull();
      expect(adminAll.canViewAllUnits).toBe(true);

      const adminValid = await resolveActiveAdminUnit(admin, {
        cookieValue: morrotes.id,
        db: ctx.appDb,
      });
      expect(adminValid.activeUnitId).toBe(morrotes.id);
    });

    it("F1-07 AC-3 & AC-5: cannot demote/deactivate last active admin or change own role; role/unit update revokes sessions", async () => {
      const t0 = createFixedClock("2026-12-02T10:00:00.000Z");
      const km60 = await getSeededUnit(ctx, "km60");
      const morrotes = await getSeededUnit(ctx, "morrotes");

      const auth = createStaffAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
      });

      const bootstrapAdmin: Actor = {
        realm: "staff",
        id: "bootstrap-admin",
        name: "Bootstrap",
        email: "boot@example.test",
        role: "admin",
        unitIds: [],
        isAdmin: true,
      };

      // Create the sole real admin in DB
      const adminInv = await createStaffInvitation(
        bootstrapAdmin,
        { email: "sole.admin@example.test", role: "admin", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      const adminAccept = await acceptStaffInvitation(
        {
          token: isOk(adminInv) ? adminInv.value.token : "",
          name: "Sole Admin",
          password: "SoleAdminPassword!2026",
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      const soleAdminId = isOk(adminAccept) ? adminAccept.value.userId : "";
      const soleAdminActor: Actor = {
        realm: "staff",
        id: soleAdminId,
        name: "Sole Admin",
        email: "sole.admin@example.test",
        role: "admin",
        unitIds: [],
        isAdmin: true,
      };

      // AC-3: Cannot change own role
      const selfDemote = await updateStaffRoleAndUnits(
        soleAdminActor,
        { staffId: soleAdminId, role: "manager", unitIds: [km60.id] },
        { db: ctx.appDb, clock: t0 },
      );
      expect(isErr(selfDemote)).toBe(true);

      // AC-3: Another actor cannot demote or deactivate the last active admin
      const demoteLast = await updateStaffRoleAndUnits(
        bootstrapAdmin,
        { staffId: soleAdminId, role: "manager", unitIds: [km60.id] },
        { db: ctx.appDb, clock: t0 },
      );
      expect(isErr(demoteLast)).toBe(true);

      const deactivateLast = await deactivateStaffUser(
        bootstrapAdmin,
        soleAdminId,
        { db: ctx.appDb, clock: t0 },
      );
      expect(isErr(deactivateLast)).toBe(true);

      // AC-5: Create an attendant with an active session, change role/units -> session revoked
      const attInv = await createStaffInvitation(
        soleAdminActor,
        {
          email: "att.session@example.test",
          role: "attendant",
          unitIds: [km60.id],
        },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      const attAccept = await acceptStaffInvitation(
        {
          token: isOk(attInv) ? attInv.value.token : "",
          name: "Atendente",
          password: "AttendantPassword!2026",
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      const attId = isOk(attAccept) ? attAccept.value.userId : "";

      const sessionsBefore = await ctx.appDb
        .select()
        .from(staffSession)
        .where(eq(staffSession.userId, attId));
      expect(sessionsBefore.length).toBeGreaterThanOrEqual(1);

      const updated = await updateStaffRoleAndUnits(
        soleAdminActor,
        { staffId: attId, role: "manager", unitIds: [morrotes.id] },
        { db: ctx.appDb, clock: t0 },
      );
      expect(isOk(updated)).toBe(true);

      const sessionsAfter = await ctx.appDb
        .select()
        .from(staffSession)
        .where(eq(staffSession.userId, attId));
      expect(sessionsAfter).toHaveLength(0);

      // F1-07 hardening: Two concurrent admin demotions via Promise.all never leave 0 active admins
      const admin2Inv = await createStaffInvitation(
        soleAdminActor,
        { email: "second.admin@example.test", role: "admin", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      const admin2Accept = await acceptStaffInvitation(
        {
          token: isOk(admin2Inv) ? admin2Inv.value.token : "",
          name: "Second Admin",
          password: "SecondAdminPassword!2026",
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      const secondAdminId = isOk(admin2Accept) ? admin2Accept.value.userId : "";
      const secondAdminActor: Actor = {
        realm: "staff",
        id: secondAdminId,
        name: "Second Admin",
        email: "second.admin@example.test",
        role: "admin",
        unitIds: [],
        isAdmin: true,
      };

      const [demote1, demote2] = await Promise.all([
        updateStaffRoleAndUnits(
          soleAdminActor,
          { staffId: secondAdminId, role: "manager", unitIds: [km60.id] },
          { db: ctx.appDb, clock: t0 },
        ),
        updateStaffRoleAndUnits(
          secondAdminActor,
          { staffId: soleAdminId, role: "manager", unitIds: [km60.id] },
          { db: ctx.appDb, clock: t0 },
        ),
      ]);
      expect([demote1, demote2].filter((r) => isOk(r))).toHaveLength(1);
      expect([demote1, demote2].filter((r) => isErr(r))).toHaveLength(1);
    });

    it("F1-07 AC-4: manager of unit A sees only unit A audit events (never unit B or null-unit events), with cursor pagination", async () => {
      const km60 = await getSeededUnit(ctx, "km60");
      const morrotes = await getSeededUnit(ctx, "morrotes");

      await recordAudit(ctx.appDb, {
        actor: { id: "s1", role: "attendant" },
        action: "stock.edit",
        entityType: "stock_level",
        entityId: "e-km60-1",
        unitId: km60.id,
        payload: { delta: 1 },
      });
      await recordAudit(ctx.appDb, {
        actor: { id: "s1", role: "attendant" },
        action: "stock.edit",
        entityType: "stock_level",
        entityId: "e-km60-2",
        unitId: km60.id,
        payload: { delta: 2 },
      });
      await recordAudit(ctx.appDb, {
        actor: { id: "s2", role: "attendant" },
        action: "stock.edit",
        entityType: "stock_level",
        entityId: "e-morrotes-1",
        unitId: morrotes.id,
        payload: { delta: 3 },
      });
      await recordAudit(ctx.appDb, {
        actor: { id: "adm-1", role: "admin" },
        action: "staff.invitation_created",
        entityType: "staff_invitation",
        entityId: "e-global-1",
        unitId: null,
        payload: { role: "attendant" },
      });

      const managerKm60: Actor = {
        realm: "staff",
        id: "mgr-km60",
        name: "Gerente KM60",
        email: "mgr@example.test",
        role: "manager",
        unitIds: [km60.id],
        isAdmin: false,
      };

      // Default list for managerKm60 returns ONLY km60 rows (never morrotes or null)
      const page1 = await listAuditLogs(
        managerKm60,
        { limit: 1 },
        { db: ctx.appDb },
      );
      expect(isOk(page1)).toBe(true);
      if (isOk(page1)) {
        expect(page1.value.items).toHaveLength(1);
        expect(page1.value.items[0]?.unitId).toBe(km60.id);
        expect(page1.value.nextCursor).not.toBeNull();

        const page2 = await listAuditLogs(
          managerKm60,
          { limit: 10, cursor: page1.value.nextCursor! },
          { db: ctx.appDb },
        );
        expect(isOk(page2)).toBe(true);
        if (isOk(page2)) {
          expect(page2.value.items).toHaveLength(1);
          expect(page2.value.items[0]?.unitId).toBe(km60.id);
          expect(page2.value.items[0]?.id).not.toBe(page1.value.items[0]?.id);
          expect(page2.value.nextCursor).toBeNull();
        }
      }

      // IDOR: requesting unit B (morrotes) is FORBIDDEN for manager of km60
      await expectForbidden(
        (actor) =>
          listAuditLogs(actor, { unitId: morrotes.id }, { db: ctx.appDb }),
        [managerKm60],
      );
    });
  },
);
