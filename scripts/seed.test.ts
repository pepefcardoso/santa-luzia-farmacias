import { describe, expect, it } from "vitest";
import {
  ProductionSeedForbiddenError,
  assertSeedAllowed,
  runSeed,
} from "./seed";

describe("scripts/seed", () => {
  it("F0-07 AC-5: refuses to run when NODE_ENV=production", async () => {
    expect(() => assertSeedAllowed("production")).toThrow(
      ProductionSeedForbiddenError,
    );
    await expect(
      runSeed({
        nodeEnv: "production",
        databaseUrl: "postgres://unused:unused@127.0.0.1:5432/unused",
      }),
    ).rejects.toThrow(ProductionSeedForbiddenError);
  });

  it("allows development and test environments", () => {
    expect(() => assertSeedAllowed("development")).not.toThrow();
    expect(() => assertSeedAllowed("test")).not.toThrow();
  });
});
