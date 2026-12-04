import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SensitivePayloadError } from "@/lib/db/audit";
import { createJobQueue, JobValidationError } from "@/modules/jobs/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import { getJobsHealthStatus } from "@/modules/jobs/queries";
import { job } from "@/modules/jobs/schema";
import { resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeMutableClock(initialIso: string) {
  let current = new Date(initialIso);
  return {
    now: () => new Date(current.getTime()),
    advanceMs(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

/**
 * Reusable contract test suite for any JobQueue implementation (F3-00 AC-1).
 */
async function jobQueueContract(
  ctx: IntegrationDbContext,
  factory: () => JobQueue,
): Promise<void> {
  const clock = makeMutableClock("2026-12-04T12:00:00.000Z");
  const queue = factory();
  const seen: string[] = [];
  let failOnce = true;

  queue.registerHandler(
    "contract.echo",
    z.object({ key: z.string() }),
    async (data) => {
      if (data.key === "retry-me" && failOnce) {
        failOnce = false;
        throw new Error("TRANSIENT");
      }
      seen.push(data.key);
    },
    { timeoutMs: 5_000 },
  );
  queue.registerSchedule({
    name: "contract.echo",
    every: "1m",
    data: { key: "scheduled" },
  });

  // Enqueue + dedupe
  const first = await queue.enqueue(
    ctx.appDb,
    "contract.echo",
    { key: "hello" },
    { dedupeKey: "contract-hello", runAt: clock.now() },
  );
  const dup = await queue.enqueue(
    ctx.appDb,
    "contract.echo",
    { key: "hello" },
    { dedupeKey: "contract-hello", runAt: clock.now() },
  );
  expect(first.deduped).toBe(false);
  expect(dup.deduped).toBe(true);

  // Retry
  await queue.enqueue(
    ctx.appDb,
    "contract.echo",
    { key: "retry-me" },
    { runAt: clock.now(), maxAttempts: 2 },
  );

  // Schedule
  const tick1 = await queue.tickScheduler({ clock, db: ctx.appDb });
  const tick2 = await queue.tickScheduler({ clock, db: ctx.appDb });
  expect(tick1.enqueued).toBe(1);
  expect(tick2.enqueued).toBe(0);

  // Run first wave: "hello" + "scheduled" succeed, "retry-me" fails & backs off 20s
  const wave1 = await queue.runOnce({ clock, db: ctx.appDb, maxJobs: 10 });
  expect(wave1.claimed).toBe(3);
  expect(wave1.succeeded).toBe(2);
  expect(wave1.failed).toBe(1);

  // Advance 25s -> retry succeeds
  clock.advanceMs(25_000);
  const wave2 = await queue.runOnce({ clock, db: ctx.appDb, maxJobs: 10 });
  expect(wave2.succeeded).toBe(1);
  expect(seen.sort()).toEqual(["hello", "retry-me", "scheduled"]);

  // Stop is clean
  await queue.stopWorker({ timeoutMs: 1_000 });
}

describe.skipIf(!hasDatabase)(
  "F3-00 Postgres job queue & scheduler (integration)",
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

    it("F3-00 AC-1: jobQueueContract passes (enqueue, dedupe, retry, schedule, stop)", async () => {
      await jobQueueContract(ctx, () =>
        createJobQueue({ db: ctx.appDb, workerId: "test-contract" }),
      );
    });

    it("F3-00 AC-2: enqueue(tx, ...) rolled back with caller transaction leaves zero jobs", async () => {
      const queue = createJobQueue({ db: ctx.appDb });
      queue.registerHandler(
        "test.atomic",
        z.object({ ref: z.string() }),
        async () => {},
      );

      await expect(
        ctx.appDb.transaction(async (tx) => {
          await queue.enqueue(tx, "test.atomic", { ref: "ord-99" });
          throw new Error("ROLLBACK_TX");
        }),
      ).rejects.toThrow("ROLLBACK_TX");

      const rows = await ctx.appDb.select().from(job);
      expect(rows).toHaveLength(0);
    });

    it("F3-00 AC-3: 50 jobs processed by 3 concurrent workers execute each job exactly once", async () => {
      const clock = makeMutableClock("2026-12-04T12:00:00.000Z");
      const executed: number[] = [];

      const makeWorker = (id: string) => {
        const q = createJobQueue({ db: ctx.appDb, workerId: id, concurrency: 4 });
        q.registerHandler(
          "test.batch",
          z.object({ seq: z.number().int() }),
          async (data) => {
            await new Promise((r) => setTimeout(r, 5));
            executed.push(data.seq);
          },
        );
        return q;
      };

      const w1 = makeWorker("worker-1");
      const w2 = makeWorker("worker-2");
      const w3 = makeWorker("worker-3");

      for (let i = 0; i < 50; i += 1) {
        await w1.enqueue(ctx.appDb, "test.batch", { seq: i }, { runAt: clock.now() });
      }

      const drain = async (w: JobQueue) => {
        for (;;) {
          const res = await w.runOnce({ clock, db: ctx.appDb, maxJobs: 4 });
          if (res.claimed === 0) break;
        }
      };

      await Promise.all([drain(w1), drain(w2), drain(w3)]);

      expect(executed).toHaveLength(50);
      expect(new Set(executed).size).toBe(50);
    });

    it("F3-00 AC-4: failure reschedules with exponential backoff and triggers captureServerException when exhausted", async () => {
      const clock = makeMutableClock("2026-12-04T12:00:00.000Z");
      const captureSpy = vi.fn(async () => undefined);
      const queue = createJobQueue({
        db: ctx.appDb,
        captureException: captureSpy,
      });

      queue.registerHandler(
        "test.always_fail",
        z.object({ tag: z.string() }),
        async () => {
          const e = new Error("BOOM") as Error & { code?: string };
          e.code = "UPSTREAM_DOWN";
          throw e;
        },
      );

      const { id } = await queue.enqueue(
        ctx.appDb,
        "test.always_fail",
        { tag: "x" },
        { runAt: clock.now(), maxAttempts: 2 },
      );

      // Attempt 1 fails -> backoff 20s (10s * 2^1)
      await queue.runOnce({ clock, db: ctx.appDb });
      let [row] = await ctx.appDb.select().from(job).where(eq(job.id, id!));
      expect(row?.status).toBe("pending");
      expect(row?.attempts).toBe(1);
      expect(row?.runAt.getTime()).toBe(clock.now().getTime() + 20_000);
      expect(captureSpy).not.toHaveBeenCalled();

      // Before 20s -> not claimed
      clock.advanceMs(10_000);
      const early = await queue.runOnce({ clock, db: ctx.appDb });
      expect(early.claimed).toBe(0);

      // After 20s -> Attempt 2 fails permanently -> status=failed & captureServerException called
      clock.advanceMs(10_000);
      await queue.runOnce({ clock, db: ctx.appDb });
      [row] = await ctx.appDb.select().from(job).where(eq(job.id, id!));
      expect(row?.status).toBe("failed");
      expect(row?.attempts).toBe(2);
      expect(row?.lastErrorCode).toBe("UPSTREAM_DOWN");
      expect(captureSpy).toHaveBeenCalledTimes(1);
    });

    it("F3-00 AC-5: reclaims expired running jobs (> 2x timeout) but does not reclaim slow jobs within timeout", async () => {
      const clock = makeMutableClock("2026-12-04T12:00:00.000Z");
      const executed: string[] = [];
      const queue = createJobQueue({ db: ctx.appDb });

      queue.registerHandler(
        "test.reclaim",
        z.object({ label: z.string() }),
        async (data) => {
          executed.push(data.label);
        },
        { timeoutMs: 10_000 }, // 2x timeout = 20s
      );

      const { id: expiredId } = await queue.enqueue(
        ctx.appDb,
        "test.reclaim",
        { label: "dead-worker" },
        { runAt: clock.now() },
      );
      const { id: activeId } = await queue.enqueue(
        ctx.appDb,
        "test.reclaim",
        { label: "slow-alive" },
        { runAt: clock.now() },
      );

      // Simulate crashed worker (locked 25s ago > 20s) and slow live worker (locked 5s ago < 20s)
      await ctx.appDb
        .update(job)
        .set({
          status: "running",
          lockedAt: new Date(clock.now().getTime() - 25_000),
          lockedBy: "dead-1",
          attempts: 1,
        })
        .where(eq(job.id, expiredId!));

      await ctx.appDb
        .update(job)
        .set({
          status: "running",
          lockedAt: new Date(clock.now().getTime() - 5_000),
          lockedBy: "alive-1",
          attempts: 1,
        })
        .where(eq(job.id, activeId!));

      const res = await queue.runOnce({ clock, db: ctx.appDb });
      expect(res.reclaimed).toBe(1);
      expect(res.succeeded).toBe(1);
      expect(executed).toEqual(["dead-worker"]);

      const [stillRunning] = await ctx.appDb
        .select()
        .from(job)
        .where(eq(job.id, activeId!));
      expect(stillRunning?.status).toBe("running");
    });

    it("F3-00 AC-6, AC-7, AC-8: scheduler slot dedupe + sensitive payload & schema rejection", async () => {
      const clock = makeMutableClock("2026-12-04T12:00:10.000Z");
      const queue = createJobQueue({ db: ctx.appDb });
      queue.registerHandler(
        "test.sched",
        z.object({ ok: z.boolean() }),
        async () => {},
      );
      queue.registerSchedule({
        name: "test.sched",
        every: "1m",
        data: { ok: true },
      });

      const t1 = await queue.tickScheduler({ clock, db: ctx.appDb });
      clock.advanceMs(15_000); // still 12:00 slot
      const t2 = await queue.tickScheduler({ clock, db: ctx.appDb });
      clock.advanceMs(45_000); // now 12:01 slot
      const t3 = await queue.tickScheduler({ clock, db: ctx.appDb });

      expect(t1.enqueued).toBe(1);
      expect(t2.enqueued).toBe(0);
      expect(t3.enqueued).toBe(1);

      await expect(
        queue.enqueue(ctx.appDb, "test.sched", { ok: "nope" }),
      ).rejects.toThrow(JobValidationError);

      queue.registerHandler(
        "test.pii",
        z.object({ email: z.string() }),
        async () => {},
      );
      await expect(
        queue.enqueue(ctx.appDb, "test.pii", { email: "a@b.test" }),
      ).rejects.toThrow(SensitivePayloadError);
    });

    it("F3-00 AC-10: stopWorker waits for in-flight handler and does not lose jobs", async () => {
      const clock = makeMutableClock("2026-12-04T12:00:00.000Z");
      let finished = false;
      const queue = createJobQueue({ db: ctx.appDb });
      queue.registerHandler(
        "test.slow",
        z.object({}),
        async () => {
          await new Promise((r) => setTimeout(r, 150));
          finished = true;
        },
        { timeoutMs: 5_000 },
      );

      const { id } = await queue.enqueue(ctx.appDb, "test.slow", {}, { runAt: clock.now() });
      const runPromise = queue.runOnce({ clock, db: ctx.appDb });
      await new Promise((r) => setTimeout(r, 30));

      await queue.stopWorker({ timeoutMs: 2_000 });
      await runPromise;

      expect(finished).toBe(true);
      const [row] = await ctx.appDb.select().from(job).where(eq(job.id, id!));
      expect(row?.status).toBe("done");
    });

    it("F3-00 AC-11 & AC-12: health reports degraded on stale pending job; app role cannot run DDL but runs worker DML", async () => {
      const clock = makeMutableClock("2026-12-04T12:00:00.000Z");
      const queue = createJobQueue({ db: ctx.appDb });
      queue.registerHandler("test.health", z.object({}), async () => {});

      // Stale pending job (6 minutes old)
      await queue.enqueue(
        ctx.appDb,
        "test.health",
        {},
        { runAt: new Date(clock.now().getTime() - 6 * 60_000) },
      );

      const health = await getJobsHealthStatus({ db: ctx.appDb, clock });
      expect(health.status).toBe("degraded");
      expect(health.oldestPendingAgeSeconds).toBeGreaterThan(300);

      // AC-12: DDL with role `app` fails
      await expect(
        ctx.appDb.execute(sql`CREATE TABLE forbidden_ddl_test (id int)`),
      ).rejects.toThrow();

      // Worker succeeds using only DML on `app` role
      const runRes = await queue.runOnce({ clock, db: ctx.appDb });
      expect(runRes.succeeded).toBe(1);
    });
  },
);
