import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditLog, domainEvent } from "@/lib/db/schema";
import { type IntegrationDbContext, setupIntegrationDb } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

describe.skipIf(!hasDatabase)("F0-07: database foundation (real Postgres)", () => {
  let ctx: IntegrationDbContext;

  beforeAll(async () => {
    ctx = await setupIntegrationDb();
  });

  afterAll(async () => {
    if (ctx) {
      await ctx.cleanup();
    }
  });

  it("F0-07 AC-1 & AC-2: app role can INSERT/SELECT audit_log & domain_event, but UPDATE/DELETE fail", async () => {
    const [auditRow] = await ctx.appDb
      .insert(auditLog)
      .values({
        actorId: "int-test",
        actorRole: "system",
        action: "test.audit",
        entityType: "test",
        entityId: "1",
        payload: { ok: true },
      })
      .returning();

    expect(auditRow?.id).toBeDefined();

    await expect(
      ctx.appDb
        .update(auditLog)
        .set({ action: "tampered" })
        .where(eq(auditLog.id, auditRow!.id)),
    ).rejects.toThrow();

    await expect(
      ctx.appDb.delete(auditLog).where(eq(auditLog.id, auditRow!.id)),
    ).rejects.toThrow();

    const [eventRow] = await ctx.appDb
      .insert(domainEvent)
      .values({
        eventType: "test.created",
        aggregateType: "test",
        aggregateId: "1",
        payload: { ok: true },
      })
      .returning();

    expect(eventRow?.id).toBeDefined();

    await expect(
      ctx.appDb
        .update(domainEvent)
        .set({ eventType: "tampered" })
        .where(eq(domainEvent.id, eventRow!.id)),
    ).rejects.toThrow();

    await expect(
      ctx.appDb.delete(domainEvent).where(eq(domainEvent.id, eventRow!.id)),
    ).rejects.toThrow();
  });

  it("F0-07 AC-3: app role cannot execute DDL statements", async () => {
    await expect(
      ctx.appPool.query("CREATE TABLE should_fail (id int);"),
    ).rejects.toThrow();

    await expect(
      ctx.appPool.query("DROP TABLE audit_log;"),
    ).rejects.toThrow();
  });
});
