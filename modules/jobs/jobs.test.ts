import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SensitivePayloadError } from "@/lib/db/audit";
import type { DbExecutor } from "@/lib/db/types";
import { createJobQueue, JobValidationError } from "./queue";
import {
  buildScheduleDedupeKey,
  computeBackoffMs,
  computeScheduleSlot,
} from "./scheduler";

describe("F3-00 Jobs scheduler, backoff, and payload guards (unit)", () => {
  it("computes exponential backoff min(10s * 2^attempts, 15 min)", () => {
    expect(computeBackoffMs(1)).toBe(20_000);
    expect(computeBackoffMs(2)).toBe(40_000);
    expect(computeBackoffMs(3)).toBe(80_000);
    expect(computeBackoffMs(10)).toBe(15 * 60_000);
  });

  it("F3-00 AC-6: deterministic slot keys dedupe within the same slot and advance on the next slot", () => {
    const every1m = { name: "maintenance.heartbeat", every: "1m" as const };
    const t1 = new Date("2026-12-04T12:00:05.000Z");
    const t2 = new Date("2026-12-04T12:00:49.000Z");
    const t3 = new Date("2026-12-04T12:01:00.000Z");

    expect(buildScheduleDedupeKey(every1m, t1)).toBe(
      "maintenance.heartbeat@2026-12-04T12:00:00.000Z",
    );
    expect(buildScheduleDedupeKey(every1m, t2)).toBe(
      buildScheduleDedupeKey(every1m, t1),
    );
    expect(buildScheduleDedupeKey(every1m, t3)).toBe(
      "maintenance.heartbeat@2026-12-04T12:01:00.000Z",
    );

    // dailyAt 03:00 America/Sao_Paulo (UTC-3 => 06:00Z)
    const daily = { name: "maintenance.job_cleanup", dailyAt: "03:00" };
    expect(
      computeScheduleSlot(daily, new Date("2026-12-04T05:59:00.000Z")),
    ).toBeNull();
    expect(
      buildScheduleDedupeKey(daily, new Date("2026-12-04T06:00:00.000Z")),
    ).toBe("maintenance.job_cleanup@2026-12-04T03:00:00-03:00");
    expect(
      buildScheduleDedupeKey(daily, new Date("2026-12-04T15:30:00.000Z")),
    ).toBe("maintenance.job_cleanup@2026-12-04T03:00:00-03:00");
  });

  it("F3-00 AC-7 & AC-8: rejects sensitive keys, email values, unknown job names, and invalid Zod payloads before DB", async () => {
    const queue = createJobQueue();
    queue.registerHandler(
      "test.order_notify",
      z.object({
        orderId: z.string().min(1),
        note: z.string().optional(),
        email: z.string().optional(),
        token: z.string().optional(),
      }),
      async () => {},
    );

    const unusedDb = {} as DbExecutor;

    // AC-8: unknown job name
    await expect(
      queue.enqueue(unusedDb, "unknown.job", {}),
    ).rejects.toThrow(JobValidationError);

    // AC-8: schema violation
    await expect(
      queue.enqueue(unusedDb, "test.order_notify", { orderId: "" }),
    ).rejects.toThrow(JobValidationError);

    // AC-7: sensitive key "email"
    await expect(
      queue.enqueue(unusedDb, "test.order_notify", {
        orderId: "ord-1",
        email: "cliente@example.test",
      }),
    ).rejects.toThrow(SensitivePayloadError);

    // AC-7: sensitive key "token"
    await expect(
      queue.enqueue(unusedDb, "test.order_notify", {
        orderId: "ord-1",
        token: "secret-token",
      }),
    ).rejects.toThrow(SensitivePayloadError);

    // AC-7: email value inside an otherwise benign field
    await expect(
      queue.enqueue(unusedDb, "test.order_notify", {
        orderId: "ord-1",
        note: "contato joao@example.test",
      }),
    ).rejects.toThrow(SensitivePayloadError);

    // Payload size limit (> 16 KB)
    await expect(
      queue.enqueue(unusedDb, "test.order_notify", {
        orderId: "ord-1",
        note: "x".repeat(17_000),
      }),
    ).rejects.toThrow(JobValidationError);
  });
});
