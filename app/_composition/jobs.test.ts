import { describe, expect, it } from "vitest";
import { shouldStartJobs } from "./jobs";

describe("F3-00 AC-9: worker startup guard", () => {
  it("never starts worker or scheduler when NODE_ENV=test", () => {
    expect(
      shouldStartJobs({
        NODE_ENV: "test",
        NEXT_RUNTIME: "nodejs",
        WORKER_ENABLED: true,
      }),
    ).toBe(false);
  });

  it("respects WORKER_ENABLED=false and non-nodejs runtimes", () => {
    expect(
      shouldStartJobs({
        NODE_ENV: "production",
        NEXT_RUNTIME: "nodejs",
        WORKER_ENABLED: false,
      }),
    ).toBe(false);
    expect(
      shouldStartJobs({
        NODE_ENV: "production",
        NEXT_RUNTIME: "edge",
        WORKER_ENABLED: true,
      }),
    ).toBe(false);
    expect(
      shouldStartJobs({
        NODE_ENV: "production",
        NEXT_RUNTIME: "nodejs",
        WORKER_ENABLED: true,
      }),
    ).toBe(true);
  });
});
