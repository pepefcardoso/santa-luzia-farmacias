import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppDatabase } from "@/lib/db/types";
import { isErr, ok } from "@/lib/result";
import { withPublicAction } from "./action-wrappers";

describe("F1-05 AC-9: withPublicAction fail-closed rate limiting", () => {
  it("F1-05 AC-9: denies with generic error and never runs handler when consume throws", async () => {
    const handler = vi.fn(async () => ok({ reached: true }));
    const brokenDb = {
      insert() {
        throw new Error("DB connection refused");
      },
    } as unknown as AppDatabase;

    const action = withPublicAction(z.object({ email: z.string() }), handler, {
      rateLimit: {
        key: ({ input }) => `test:${input.email}`,
        limit: 5,
        windowSeconds: 60,
      },
      deps: {
        db: brokenDb,
        clientIp: "203.0.113.10",
      },
    });

    const result = await action({ email: "user@example.test" });

    expect(handler).not.toHaveBeenCalled();
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.code).toBe("RATE_LIMITED");
      expect(result.error.message).not.toContain("DB connection refused");
    }
  });
});
