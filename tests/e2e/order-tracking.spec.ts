import { expect, test } from "@playwright/test";

const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:8025";

test.describe("F3a-02 Order access, tracking page, and unavailable 404", () => {
  test("F3a-02 AC-4: /pedido/[publicId] without cookie returns 404 identical to non-existent order", async ({
    page,
  }) => {
    const res1 = await page.goto("/pedido/nonexistent_order_id_01");
    expect(res1?.status()).toBe(404);
    const body1 = await page.locator("main").innerText();
    expect(body1).toContain("Pedido indisponível");

    const res2 = await page.goto("/pedido/invalid!");
    expect(res2?.status()).toBe(404);
    const body2 = await page.locator("main").innerText();
    expect(body2).toContain("Pedido indisponível");
  });

  test("F3a-02 AC-2 & AC-11: invalid /acesso/[token] redirects to /pedido/indisponivel with security headers", async ({
    request,
  }) => {
    const res = await request.get("/acesso/invalid-token-format", {
      maxRedirects: 0,
    });
    expect(res.status()).toBe(303);
    expect(res.headers()["location"]).toContain("/pedido/indisponivel");
    expect(res.headers()["referrer-policy"]).toBe("no-referrer");
    expect(res.headers()["cache-control"]).toBe("no-store");
    expect(res.headers()["x-robots-tag"]).toBe("noindex");
  });

  test.skip(
    !process.env.E2E_MAILPIT_ORDER_FLOW,
    "F3a-02 AC-16: full Mailpit flow runs in CI with Mailpit + seeded checkout",
  );

  test("F3a-02 AC-16: email link opens /pedido/[publicId] without token and allows cancelling in PENDING_CONFIRMATION", async ({
    page,
    request,
  }) => {
    const listRes = await request.get(`${MAILPIT_URL}/api/v1/messages?limit=5`);
    expect(listRes.ok()).toBe(true);
    const payload = (await listRes.json()) as {
      messages?: Array<{ ID: string; Subject: string }>;
    };
    const msg = payload.messages?.find((m) => m.Subject.includes("recebido"));
    expect(msg).toBeDefined();

    const detailRes = await request.get(
      `${MAILPIT_URL}/api/v1/message/${msg!.ID}`,
    );
    const detail = (await detailRes.json()) as { Text?: string };
    const match = detail.Text?.match(/\/acesso\/([A-Za-z0-9_-]{43})/);
    expect(match?.[0]).toBeTruthy();

    await page.goto(match![0]);
    await expect(page).toHaveURL(/\/pedido\/[A-Za-z0-9_-]{16,40}$/);
    expect(page.url()).not.toContain("/acesso/");

    await expect(
      page.getByRole("heading", { name: /Pedido SL-/i }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Cancelar pedido/i }).click();
    await expect(page.getByText(/Cancelado/i)).toBeVisible();
  });
});
