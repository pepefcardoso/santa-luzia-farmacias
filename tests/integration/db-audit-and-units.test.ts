import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  emitDomainEvent,
  recordAudit,
  SensitivePayloadError,
} from "@/lib/db/audit";
import { auditLog, domainEvent, unit } from "@/lib/db/schema";
import { withTransaction } from "@/lib/db/transaction";
import { getSeededUnit, makeUnit, resetDatabase } from "./helpers";
import { type IntegrationDbContext, setupIntegrationDb } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

describe.skipIf(!hasDatabase)(
  "F1-01: transactions, audit, units, and integration harness (real Postgres)",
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

    it("F1-01 AC-1: rolls back recordAudit and emitDomainEvent when withTransaction fails", async () => {
      const km60 = await getSeededUnit(ctx, "km60");

      await expect(
        withTransaction(
          async (tx) => {
            await recordAudit(tx, {
              actor: { id: "staff-1", role: "admin" },
              action: "order.confirmed",
              entityType: "order",
              entityId: "ord-rollback",
              unitId: km60.id,
              payload: { totalCents: 1500 },
            });
            await emitDomainEvent(tx, {
              type: "order.confirmed",
              aggregateType: "order",
              aggregateId: "ord-rollback",
              payload: { totalCents: 1500 },
            });
            throw new Error("Simulated transaction failure");
          },
          { db: ctx.appDb },
        ),
      ).rejects.toThrow("Simulated transaction failure");

      const audits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, "ord-rollback"));
      expect(audits).toHaveLength(0);

      const events = await ctx.appDb
        .select()
        .from(domainEvent)
        .where(eq(domainEvent.aggregateId, "ord-rollback"));
      expect(events).toHaveLength(0);
    });

    it("F1-01 AC-2: recordAudit rejects payload containing sensitive keys and writes nothing", async () => {
      await expect(
        recordAudit(ctx.appDb, {
          actor: { id: "staff-1", role: "admin" },
          action: "customer.viewed",
          entityType: "customer",
          entityId: "cust-1",
          payload: { email: "x" },
        }),
      ).rejects.toThrow(SensitivePayloadError);

      const audits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, "cust-1"));
      expect(audits).toHaveLength(0);
    });

    it("F1-01 AC-3: app role can INSERT audit_log with unit_id and SELECT unit, but cannot mutate append-only tables or unit", async () => {
      const morrotes = await getSeededUnit(ctx, "morrotes");

      const row = await recordAudit(ctx.appDb, {
        actor: { id: "staff-2", role: "manager" },
        action: "stock.adjusted",
        entityType: "product",
        entityId: "prod-1",
        unitId: morrotes.id,
        payload: { delta: 5 },
      });

      expect(row.unitId).toBe(morrotes.id);

      await expect(
        ctx.appDb
          .update(auditLog)
          .set({ action: "tampered" })
          .where(eq(auditLog.id, row.id)),
      ).rejects.toThrow();

      await expect(
        ctx.appDb.delete(auditLog).where(eq(auditLog.id, row.id)),
      ).rejects.toThrow();

      await expect(
        ctx.appDb
          .update(unit)
          .set({ name: "Tampered" })
          .where(eq(unit.id, morrotes.id)),
      ).rejects.toThrow();

      await expect(
        ctx.appDb.delete(unit).where(eq(unit.id, morrotes.id)),
      ).rejects.toThrow();
    });

    it("F1-01 AC-4: unit contains exactly km60 and morrotes after migrate and re-running seed does not duplicate", async () => {
      const unitsBefore = await ctx.appDb.select().from(unit);
      expect(unitsBefore.map((u) => u.slug).sort()).toEqual([
        "km60",
        "morrotes",
      ]);

      // Re-run idempotent seed SQL from migration 0001
      await ctx.migratorPool.query(`
        INSERT INTO "unit" ("slug", "name", "short_name")
        VALUES
          ('km60', 'Unidade KM 60', 'KM 60'),
          ('morrotes', 'Unidade Morrotes', 'Morrotes')
        ON CONFLICT ("slug") DO NOTHING;
      `);

      const unitsAfter = await ctx.appDb.select().from(unit);
      expect(unitsAfter).toHaveLength(2);
      expect(unitsAfter.map((u) => u.slug).sort()).toEqual([
        "km60",
        "morrotes",
      ]);
    });

    it("F1-01 AC-5: resetDatabase clears test tables and synthetic units while preserving reference units", async () => {
      const km60 = await getSeededUnit(ctx, "km60");
      await makeUnit(ctx, { slug: "synthetic-unit-test" });

      await recordAudit(ctx.appDb, {
        actor: { id: "staff-1", role: "admin" },
        action: "test.before_reset",
        entityType: "test",
        entityId: "reset-1",
        unitId: km60.id,
        payload: { ok: true },
      });

      await emitDomainEvent(ctx.appDb, {
        type: "test.before_reset",
        aggregateType: "test",
        aggregateId: "reset-1",
        payload: { ok: true },
      });

      await resetDatabase(ctx);

      const auditsAfter = await ctx.appDb.select().from(auditLog);
      const eventsAfter = await ctx.appDb.select().from(domainEvent);
      const unitsAfter = await ctx.appDb.select().from(unit);

      expect(auditsAfter).toHaveLength(0);
      expect(eventsAfter).toHaveLength(0);
      expect(unitsAfter.map((u) => u.slug).sort()).toEqual([
        "km60",
        "morrotes",
      ]);
    });
  },
);
