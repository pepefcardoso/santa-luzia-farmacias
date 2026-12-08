import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const FAKE_WEBHOOK_SECRET =
  process.env.FAKE_PAYMENT_WEBHOOK_SECRET ??
  "dev-fake-payment-webhook-secret-do-not-use-in-prod";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const CARD_DECLINED_GENERIC_MESSAGE =
  "Pagamento não autorizado. Confira os dados ou use outro cartão";

async function seedCardOrderWithPayToken(
  pool: Pool,
  options?: { totalCents?: number },
) {
  const suffix = randomUUID().slice(0, 8);
  const totalCents = options?.totalCents ?? 10_000;

  const unitRes = await pool.query<{ id: string }>(
    `SELECT id FROM unit WHERE slug = 'km60' LIMIT 1`,
  );
  const unitId = unitRes.rows[0]?.id;
  if (!unitId) {
    throw new Error("Seeded unit km60 not found in database.");
  }

  // Enable Pix + Card with fake provider and 3x installments (min R$ 20,00)
  await pool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES
       ('payments.pix.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
       ('payments.pix.provider', 'global', '00000000-0000-0000-0000-000000000000', '"fake"'::jsonb, 1),
       ('payments.card.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
       ('payments.card.provider', 'global', '00000000-0000-0000-0000-000000000000', '"fake"'::jsonb, 1),
       ('payments.card.maxInstallments', 'global', '00000000-0000-0000-0000-000000000000', '3'::jsonb, 1),
       ('payments.card.minInstallmentCents', 'global', '00000000-0000-0000-0000-000000000000', '2000'::jsonb, 1),
       ('payments.card.statementDescriptor', 'global', '00000000-0000-0000-0000-000000000000', '"SANTA LUZIA"'::jsonb, 1)
     ON CONFLICT ("key", "scope", "scope_id")
     DO UPDATE SET "value" = EXCLUDED."value", "version" = "app_setting"."version" + 1, "updated_at" = now()`,
  );

  const catRes = await pool.query<{ id: string }>(
    `INSERT INTO category (name, slug, sellable, published)
     VALUES ($1, $2, true, true)
     RETURNING id`,
    [`Cosméticos Cartão E2E ${suffix}`, `cosmeticos-card-e2e-${suffix}`],
  );
  const categoryId = catRes.rows[0]!.id;

  const prodRes = await pool.query<{ id: string }>(
    `INSERT INTO product (name, slug, category_id, price_cents, status, description, max_per_cart)
     VALUES ($1, $2, $3, $4, 'published', $5, 10)
     RETURNING id`,
    [
      `Sérum Facial E2E ${suffix}`,
      `serum-card-e2e-${suffix}`,
      categoryId,
      totalCents,
      "Sérum facial hidratante para teste ponta a ponta de pagamento com cartão de crédito.",
    ],
  );
  const productId = prodRes.rows[0]!.id;

  const seqRes = await pool.query<{ seq: string }>(
    `SELECT nextval('public.order_number_seq')::text AS seq`,
  );
  const orderNumber = `SL-${String(seqRes.rows[0]!.seq).padStart(6, "0")}`;
  const publicId = randomBytes(16).toString("base64url");
  const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1_000);

  const ordRes = await pool.query<{ id: string }>(
    `INSERT INTO "order" (
       number, public_id, unit_id, contact_name, contact_email, contact_phone,
       fulfillment_type, payment_mode, status, fiscal_status,
       subtotal_cents, discount_cents, shipping_cents, total_cents, refunded_cents,
       idempotency_key, request_hash, confirmed_at, expires_at
     )
     VALUES (
       $1, $2, $3, 'Cliente E2E Cartão', $4, '(48) 99988-7766',
       'pickup', 'online', 'AWAITING_PAYMENT', 'not_entered',
       $5, 0, 0, $5, 0,
       $6, $7, now(), $8
     )
     RETURNING id`,
    [
      orderNumber,
      publicId,
      unitId,
      `e2e-card-${suffix}@example.test`,
      totalCents,
      randomUUID(),
      "b".repeat(64),
      expiresAt,
    ],
  );
  const orderId = ordRes.rows[0]!.id;

  await pool.query(
    `INSERT INTO order_item (
       order_id, product_id, name_snapshot, unit_price_cents,
       original_quantity, quantity, line_total_cents
     )
     VALUES ($1, $2, $3, $4, 1, 1, $4)`,
    [orderId, productId, `Sérum Facial E2E ${suffix}`, totalCents],
  );

  await pool.query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, actor_type)
     VALUES ($1, NULL, 'PENDING_CONFIRMATION', 'customer'),
            ($1, 'PENDING_CONFIRMATION', 'AWAITING_PAYMENT', 'staff')`,
    [orderId],
  );

  await pool.query(
    `INSERT INTO stock_reservation (
       unit_id, product_id, qty, reference_type, reference_id, status, expires_at
     )
     VALUES ($1, $2, 1, 'order', $3, 'active', $4)`,
    [unitId, productId, orderId, expiresAt],
  );

  // Mint pay+view access token directly in DB
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken, "utf8").digest();
  await pool.query(
    `INSERT INTO order_access_token (order_id, token_hash, scopes, label, expires_at)
     VALUES ($1, $2, ARRAY['pay', 'view']::text[], 'e2e_card', $3)`,
    [orderId, tokenHash, expiresAt],
  );

  return { orderId, orderNumber, publicId, rawToken, totalCents };
}

test.describe("F3c-01: /pagar/[publicId] credit card flow, zero PAN/CVV traffic, lockout, and mobile axe", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("AC-2, AC-3, AC-6: approved card flow sends ONLY token/installments/attemptId (never PAN/CVV), passes axe 390x844, and emits strict headers", async ({
    page,
    request,
  }) => {
    test.skip(!hasDatabase, "DATABASE_URL not configured");
    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });

    try {
      const seeded = await seedCardOrderWithPayToken(pool, {
        totalCents: 10_000,
      });

      const capturedActionBodies: string[] = [];
      const forbiddenPatterns = [
        /\bpan\b/i,
        /\bcvv\b/i,
        /\bcvc\b/i,
        /card_?number/i,
        /holder_?name/i,
        /expiry/i,
        /\b4111\d{12}\b/,
      ];

      page.on("request", (req) => {
        if (
          req.url().startsWith("http://127.0.0.1:3000") &&
          req.method() === "POST"
        ) {
          const body = req.postData() ?? "";
          capturedActionBodies.push(body);
          for (const pat of forbiddenPatterns) {
            expect(body).not.toMatch(pat);
          }
        }
      });

      // Exchange access token for pay cookie -> lands on /pagar/[publicId]
      const res = await page.goto(`/acesso/${seeded.rawToken}`, {
        waitUntil: "networkidle",
      });
      expect(res?.status()).toBe(200);
      await expect(page).toHaveURL(new RegExp(`/pagar/${seeded.publicId}$`));

      // AC-6: /pagar headers
      expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
      expect(res?.headers()["cache-control"]).toBe("no-store");
      expect(res?.headers()["x-robots-tag"]).toBe("noindex");
      const pagarCsp =
        res?.headers()["content-security-policy"] ??
        res?.headers()["content-security-policy-report-only"] ??
        "";
      expect(pagarCsp).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
      expect(pagarCsp).toContain("frame-ancestors 'none'");

      // Switch to Cartão de crédito tab
      await page.getByRole("tab", { name: "Cartão de crédito" }).click();
      await expect(page.getByTestId("card-installments-select")).toBeVisible();
      await expect(page.getByTestId("fake-card-capture")).toBeVisible();

      // Verify 1x, 2x, 3x options for R$ 100,00
      const select = page.getByTestId("card-installments-select");
      await expect(select.locator("option")).toHaveCount(3);
      await select.selectOption("3");

      // Axe a11y scan on 390x844 in Cartão tab
      const axeBefore = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeBefore.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // Submit approved fake card
      await page.getByTestId("card-pay-submit").click();
      await expect(
        page.getByRole("heading", { name: "Pagamento confirmado!" }),
      ).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/pedido/${seeded.publicId}$`), {
        timeout: 10_000,
      });

      // AC-2: confirm Server Action payload carried ONLY publicId, token, installments, attemptId
      const cardActionBody = capturedActionBodies.find((b) =>
        b.includes("tok_fake_approve_"),
      );
      expect(cardActionBody).toBeTruthy();
      expect(cardActionBody).toContain(seeded.publicId);
      expect(cardActionBody).toContain("attemptId");
      expect(cardActionBody).toContain("installments");

      // AC-6: non-/pagar routes do not leak provider origins
      const checkoutRes = await request.get("/checkout");
      const checkoutCsp =
        checkoutRes.headers()["content-security-policy"] ??
        checkoutRes.headers()["content-security-policy-report-only"] ??
        "";
      expect(checkoutCsp).toContain("frame-src 'none'");
    } finally {
      await pool.end();
    }
  });

  test("AC-3 & AC-4: declined shows generic message, 3 declines trigger 30-min lockout banner (axe clean 390x844)", async ({
    page,
  }) => {
    test.skip(!hasDatabase, "DATABASE_URL not configured");
    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });

    try {
      const seeded = await seedCardOrderWithPayToken(pool, {
        totalCents: 6_000,
      });

      await page.goto(`/acesso/${seeded.rawToken}`, {
        waitUntil: "networkidle",
      });
      await page.getByRole("tab", { name: "Cartão de crédito" }).click();

      // Select Declined scenario
      await page.getByLabel(/Recusado pela operadora/i).check();

      // 1st decline -> generic message
      await page.getByTestId("card-pay-submit").click();
      await expect(page.locator('main [role="alert"]')).toContainText(
        CARD_DECLINED_GENERIC_MESSAGE,
      );

      // 2nd decline -> generic message
      await page.getByTestId("card-pay-submit").click();
      await expect(page.locator('main [role="alert"]')).toContainText(
        CARD_DECLINED_GENERIC_MESSAGE,
      );

      // 3rd decline -> lockout banner appears, card submit hidden, no internal counter exposed
      await page.getByTestId("card-pay-submit").click();
      const lockoutBanner = page.getByTestId("card-lockout-banner");
      await expect(lockoutBanner).toBeVisible();
      await expect(lockoutBanner).toContainText(
        "Tentativas de pagamento com cartão temporariamente bloqueadas",
      );
      await expect(page.getByTestId("card-pay-submit")).toHaveCount(0);

      // Axe check in locked state on 390x844
      const axeLocked = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeLocked.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);
    } finally {
      await pool.end();
    }
  });

  test("AC-3: IN_REVIEW displays 'Pagamento em análise', then signed webhook transitions to PAID and redirects (axe clean 390x844)", async ({
    page,
    request,
  }) => {
    test.skip(!hasDatabase, "DATABASE_URL not configured");
    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });

    try {
      const seeded = await seedCardOrderWithPayToken(pool, {
        totalCents: 8_000,
      });

      await page.goto(`/acesso/${seeded.rawToken}`, {
        waitUntil: "networkidle",
      });
      await page.getByRole("tab", { name: "Cartão de crédito" }).click();
      await page.getByLabel(/Em análise antifraude/i).check();
      await page.getByTestId("card-pay-submit").click();

      await expect(page.getByTestId("card-in-review")).toBeVisible();
      await expect(page.getByTestId("card-in-review")).toContainText(
        "Pagamento em análise",
      );

      // Axe check in IN_REVIEW state on 390x844
      const axeReview = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeReview.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // Fetch created payment provider_ref from DB and send signed fake webhook to mark PAID
      const payRes = await pool.query<{ provider_ref: string }>(
        `SELECT provider_ref FROM payment WHERE order_id = $1 AND method = 'credit_card' ORDER BY created_at DESC LIMIT 1`,
        [seeded.orderId],
      );
      const providerRef = payRes.rows[0]?.provider_ref;
      expect(providerRef).toBeTruthy();

      const wireBody = JSON.stringify({
        id: `evt_e2e_card_${randomUUID()}`,
        payment_ref: providerRef,
        event_status: "PAID",
        amount_cents: seeded.totalCents,
        currency: "BRL",
        occurred_at: new Date().toISOString(),
        simulate_provider_state: true,
      });
      const sig = createHmac("sha256", FAKE_WEBHOOK_SECRET)
        .update(wireBody, "utf8")
        .digest("hex");

      const whRes = await request.post("/api/webhooks/payments/fake", {
        data: wireBody,
        headers: {
          "content-type": "application/json",
          "x-fake-payment-signature": sig,
        },
      });
      expect(whRes.status()).toBe(200);

      // Polling on /pagar detects PAID and redirects to /pedido/[publicId]
      await expect(page).toHaveURL(new RegExp(`/pedido/${seeded.publicId}$`), {
        timeout: 15_000,
      });
    } finally {
      await pool.end();
    }
  });
});
