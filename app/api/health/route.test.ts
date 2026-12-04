import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as dbClient from "@/lib/db/client";
import * as jobsQueries from "@/modules/jobs/queries";
import { GET } from "./route";

describe("GET /api/health", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("F0-04 AC-3: returns 200 with no-store and does not leak internal data", async () => {
    const req = new NextRequest("http://localhost:3000/api/health");
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      status: "ok",
      version: expect.any(String),
      commit: expect.any(String),
    });
    expect(Object.keys(body).sort()).toEqual(["commit", "status", "version"]);
  });

  it("F0-07 AC-4: returns 503 on ?deep=1 when database is unavailable", async () => {
    vi.spyOn(dbClient, "checkDatabaseHealth").mockResolvedValueOnce(false);

    const req = new NextRequest("http://localhost:3000/api/health?deep=1");
    const res = await GET(req);

    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("degraded");
    expect(body.checks).toEqual({ db: "down", jobs: "degraded" });
  });

  it("F0-07 AC-4: returns 200 on ?deep=1 when database and jobs are healthy", async () => {
    vi.spyOn(dbClient, "checkDatabaseHealth").mockResolvedValueOnce(true);
    vi.spyOn(jobsQueries, "getJobsHealthStatus").mockResolvedValueOnce({
      status: "ok",
      pendingCount: 0,
      oldestPendingAgeSeconds: null,
    });

    const req = new NextRequest("http://localhost:3000/api/health?deep=1");
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("ok");
    expect(body.checks).toEqual({ db: "ok", jobs: "ok" });
  });

  it("F3-00 AC-11: returns 200 (not 503) with jobs: degraded when pending job is stale", async () => {
    vi.spyOn(dbClient, "checkDatabaseHealth").mockResolvedValueOnce(true);
    vi.spyOn(jobsQueries, "getJobsHealthStatus").mockResolvedValueOnce({
      status: "degraded",
      pendingCount: 3,
      oldestPendingAgeSeconds: 420,
    });

    const req = new NextRequest("http://localhost:3000/api/health?deep=1");
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("degraded");
    expect(body.checks).toEqual({ db: "ok", jobs: "degraded" });
  });
});
