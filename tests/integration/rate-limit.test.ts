import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { consume } from "@/lib/rate-limit";
import { isErr, isOk, ok } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import {
  hashRateLimitKeyPart,
  withPublicAction,
} from "@/modules/identity/commands";
import { resetDatabase } from "./helpers";
import { type IntegrationDbContext, setupIntegrationDb } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

describe.skipIf(!hasDatabase)(
  "F1-04: PostgreSQL atomic rate_limit (real Postgres)",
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

    it("F1-04 rate_limit: enforces limit and resets in the next time window (fixed clock)", async () => {
      const t0 = createFixedClock("2026-12-01T12:00:10.000Z");
      const key = "test:window";

      for (let i = 1; i <= 3; i++) {
        const res = await consume(
          key,
          { limit: 3, windowSeconds: 60 },
          { db: ctx.appDb, clock: t0 },
        );
        expect(res.allowed).toBe(true);
        expect(res.remaining).toBe(3 - i);
      }

      const fourth = await consume(
        key,
        { limit: 3, windowSeconds: 60 },
        { db: ctx.appDb, clock: t0 },
      );
      expect(fourth.allowed).toBe(false);
      expect(fourth.remaining).toBe(0);

      // Next minute window resets cleanly
      const t1 = createFixedClock("2026-12-01T12:01:05.000Z");
      const nextWindow = await consume(
        key,
        { limit: 3, windowSeconds: 60 },
        { db: ctx.appDb, clock: t1 },
      );
      expect(nextWindow.allowed).toBe(true);
      expect(nextWindow.remaining).toBe(2);
    });

    it("F1-04 rate_limit: concurrent Promise.all calls never exceed limit", async () => {
      const clock = createFixedClock("2026-12-01T12:05:00.000Z");
      const key = "test:concurrent";

      const results = await Promise.all(
        Array.from({ length: 15 }, () =>
          consume(key, { limit: 5, windowSeconds: 60 }, { db: ctx.appDb, clock }),
        ),
      );

      const allowed = results.filter((r) => r.allowed);
      const blocked = results.filter((r) => !r.allowed);

      expect(allowed).toHaveLength(5);
      expect(blocked).toHaveLength(10);
    });

    it("F1-06 AC-2: 6th customer login action attempt in 1 minute is rate-limited even with forged X-Forwarded-For, and resets after window", async () => {
      const t0 = createFixedClock("2026-12-01T13:00:05.000Z");
      const makeAction = (headers: Headers, clock = t0) =>
        withPublicAction(
          z.object({ email: z.string() }),
          async () => ok({ attempted: true }),
          {
            rateLimit: {
              key: ({ input, clientIp }) =>
                `rl:cust:login:${hashRateLimitKeyPart(clientIp)}:${hashRateLimitKeyPart(input.email)}`,
              limit: 5,
              windowSeconds: 60,
            },
            deps: { db: ctx.appDb, clock, headers },
          },
        );

      const email = "rate.customer@example.test";
      for (let i = 1; i <= 5; i++) {
        // Client rotates forged left-most X-Forwarded-For IP, Traefik appends real IP 203.0.113.50
        const headers = new Headers({
          "x-forwarded-for": `1.2.3.${i}, 203.0.113.50`,
        });
        const res = await makeAction(headers)({ email });
        expect(isOk(res)).toBe(true);
      }

      const sixth = await makeAction(
        new Headers({ "x-forwarded-for": "9.9.9.9, 203.0.113.50" }),
      )({ email });
      expect(isErr(sixth)).toBe(true);
      if (isErr(sixth)) {
        expect(sixth.error.code).toBe("RATE_LIMITED");
        expect(sixth.error.retryAfterSeconds).toBeGreaterThan(0);
      }

      // After 1 minute window advances, allowed again
      const t1 = createFixedClock("2026-12-01T13:01:05.000Z");
      const afterWindow = await makeAction(
        new Headers({ "x-forwarded-for": "203.0.113.50" }),
        t1,
      )({ email });
      expect(isOk(afterWindow)).toBe(true);
    });
  },
);
