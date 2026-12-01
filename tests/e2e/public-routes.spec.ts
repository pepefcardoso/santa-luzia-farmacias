import { expect, test } from "@playwright/test";

test.describe("F0-05 AC-1: existing public routes maintain status and redirects", () => {
  test("GET / returns 200", async ({ request }) => {
    const res = await request.get("/");
    expect(res.status()).toBe(200);
  });

  test("GET /go/km60 redirects to KM 60 WhatsApp", async ({ request }) => {
    const res = await request.get("/go/km60", { maxRedirects: 0 });
    expect([307, 308]).toContain(res.status());
    expect(res.headers()["location"]).toContain("https://wa.me/5548991565677");
  });

  test("GET /go/morrotes redirects to Morrotes WhatsApp", async ({ request }) => {
    const res = await request.get("/go/morrotes", { maxRedirects: 0 });
    expect([307, 308]).toContain(res.status());
    expect(res.headers()["location"]).toContain("https://wa.me/5548974008106");
  });

  test("GET /go/instagram redirects to Instagram", async ({ request }) => {
    const res = await request.get("/go/instagram", { maxRedirects: 0 });
    expect([307, 308]).toContain(res.status());
    expect(res.headers()["location"]).toBe(
      "https://www.instagram.com/farmaciassantaluzia/",
    );
  });

  test("GET /go/facebook redirects to Facebook", async ({ request }) => {
    const res = await request.get("/go/facebook", { maxRedirects: 0 });
    expect([307, 308]).toContain(res.status());
    expect(res.headers()["location"]).toBe(
      "https://www.facebook.com/santaluziatubarao/",
    );
  });

  test("GET /robots.txt and /sitemap.xml return 200", async ({ request }) => {
    const robots = await request.get("/robots.txt");
    expect(robots.status()).toBe(200);

    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.status()).toBe(200);
  });
});

test.describe("F0-05 AC-2: landing visual baseline (zero tolerance)", () => {
  test.beforeEach(async ({ page }) => {
    // Freeze clock for deterministic OpenBadge / FooterYear rendering
    await page.clock.setFixedTime(new Date("2026-07-15T14:00:00.000Z"));
    // Block external embeds/maps/qrserver so screenshots are 100% deterministic offline
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("http://127.0.0.1:3000") || url.startsWith("http://localhost:3000")) {
        return route.continue();
      }
      return route.abort();
    });
  });

  test("desktop 1280x800 matches baseline", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page).toHaveScreenshot("landing-desktop-1280x800.png", {
      fullPage: true,
      animations: "disabled",
      maxDiffPixels: 0,
    });
  });

  test("mobile 390x844 matches baseline", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page).toHaveScreenshot("landing-mobile-390x844.png", {
      fullPage: true,
      animations: "disabled",
      maxDiffPixels: 0,
    });
  });
});
