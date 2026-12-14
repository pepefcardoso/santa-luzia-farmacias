import { beforeEach, describe, expect, it, vi } from "vitest";

const settings: Record<string, boolean> = {};

vi.mock("@/modules/settings/queries", () => ({
  getSetting: vi.fn(async (key: string) => settings[key] ?? false),
}));

vi.mock("@/modules/catalog/queries", () => ({
  listPublicSitemapData: vi.fn(async () => ({
    categories: [{ slug: "higiene", updatedAt: new Date("2026-01-01") }],
    products: [{ slug: "shampoo", updatedAt: new Date("2026-01-01") }],
  })),
}));

import sitemap from "./sitemap";

function urls(entries: Awaited<ReturnType<typeof sitemap>>): string[] {
  return entries.map((e) => new URL(e.url).pathname);
}

describe("FX5: sitemap store URLs are gated by store.indexingEnabled", () => {
  beforeEach(() => {
    for (const key of Object.keys(settings)) delete settings[key];
  });

  it("FX5: lists no store catalog URL while store.enabled = true and store.indexingEnabled = false (closed pilot)", async () => {
    settings["store.enabled"] = true;
    settings["store.indexingEnabled"] = false;

    const paths = urls(await sitemap());

    expect(paths).not.toContain("/produtos");
    expect(paths.some((p) => p.startsWith("/produtos/"))).toBe(false);
  });

  it("FX5: lists store catalog URLs only when both store.enabled and store.indexingEnabled are true", async () => {
    settings["store.enabled"] = true;
    settings["store.indexingEnabled"] = true;

    const paths = urls(await sitemap());

    expect(paths).toContain("/produtos");
    expect(paths).toContain("/produtos/c/higiene");
    expect(paths).toContain("/produtos/shampoo");
  });

  it("FX5: lists no store catalog URL when store.enabled = false even if indexing is on", async () => {
    settings["store.enabled"] = false;
    settings["store.indexingEnabled"] = true;

    const paths = urls(await sitemap());

    expect(paths).not.toContain("/produtos");
  });
});
