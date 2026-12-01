import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("GET /api/health", () => {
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
});
