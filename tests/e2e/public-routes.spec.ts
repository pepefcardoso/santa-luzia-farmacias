import AxeBuilder from "@axe-core/playwright";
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
    // Install deterministic clock (Sunday 03:00 BRT = closed) so OpenBadge's interval
    // normalizes its text/width identically regardless of server build/render clock.
    await page.clock.install({ time: new Date("2026-07-19T06:00:00.000Z") });
    // Block external embeds/maps so screenshots are 100% deterministic offline
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("http://127.0.0.1:3000") || url.startsWith("http://localhost:3000")) {
        return route.continue();
      }
      return route.abort();
    });
  });

  test("FIX-3: desktop 1280x800 matches baseline", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/", { waitUntil: "networkidle" });
    await page.clock.runFor(60_000);
    await expect(page).toHaveScreenshot("landing-desktop-1280x800.png", {
      fullPage: true,
      animations: "disabled",
      mask: [page.getByTestId("open-badge")],
      maxDiffPixels: 0,
    });
  });

  test("FIX-3: mobile 390x844 matches baseline", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "networkidle" });
    await page.clock.runFor(60_000);
    await expect(page).toHaveScreenshot("landing-mobile-390x844.png", {
      fullPage: true,
      animations: "disabled",
      mask: [page.getByTestId("open-badge")],
      maxDiffPixels: 0,
    });
  });
});

test.describe("FIX-5: local QR code without api.qrserver.com in CSP or network", () => {
  test("FIX-5: static and nonce CSP omit qrserver, QR renders locally with zero external requests and zero serious axe violations", async ({
    page,
    request,
  }) => {
    for (const path of ["/", "/checkout"]) {
      const res = await request.get(path);
      const csp =
        res.headers()["content-security-policy"] ??
        res.headers()["content-security-policy-report-only"] ??
        "";
      expect(csp).not.toContain("qrserver");
    }

    const externalRequests: string[] = [];
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (
        url.startsWith("http://127.0.0.1:3000") ||
        url.startsWith("http://localhost:3000") ||
        url.startsWith("data:")
      ) {
        return route.continue();
      }
      externalRequests.push(url);
      return route.abort();
    });

    await page.goto("/", { waitUntil: "networkidle" });

    const qrButton = page
      .getByRole("button", { name: /Mostrar QR code para avaliação/i })
      .first();
    await qrButton.click();

    const qrImg = page.locator('img[alt^="QR code para "]').first();
    await expect(qrImg).toBeVisible();
    const src = await qrImg.getAttribute("src");
    expect(src).toMatch(/^data:image\/svg\+xml;base64,/);

    const qrExternalRequests = externalRequests.filter((u) =>
      u.includes("qrserver"),
    );
    expect(qrExternalRequests).toEqual([]);

    const axeResults = await new AxeBuilder({ page })
      .include('[data-testid="qr-popover"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    const serious = axeResults.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious).toEqual([]);
  });
});
