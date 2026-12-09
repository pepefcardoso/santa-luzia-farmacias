import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import {
  startMockCieloServer,
  type MockCieloServer,
} from "../fixtures/cielo/mock-server";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const CARD_DECLINED_GENERIC_MESSAGE =
  "Pagamento não autorizado. Confira os dados ou use outro cartão";

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServerReady(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for E2E Next server at ${url}`);
}

const GLOBAL_SCOPE_ID = "00000000-0000-0000-0000-000000000000";

const CIELO_E2E_GLOBAL_SETTING_KEYS = [
  "payments.pix.enabled",
  "payments.pix.provider",
  "payments.card.enabled",
  "payments.card.provider",
  "payments.card.maxInstallments",
  "payments.card.minInstallmentCents",
  "payments.card.statementDescriptor",
] as const;

type GlobalSettingsSnapshot = Map<string, unknown>;

async function snapshotGlobalSettings(
  pool: Pool,
  keys: readonly string[],
): Promise<GlobalSettingsSnapshot> {
  const res = await pool.query<{ key: string; value: unknown }>(
    `SELECT "key", "value" FROM "app_setting"
     WHERE "scope" = 'global'
       AND "scope_id" = $1
       AND "key" = ANY($2::text[])`,
    [GLOBAL_SCOPE_ID, keys],
  );
  const snapshot: GlobalSettingsSnapshot = new Map();
  for (const row of res.rows) {
    snapshot.set(row.key, row.value);
  }
  return snapshot;
}

async function restoreGlobalSettings(
  pool: Pool,
  keys: readonly string[],
  snapshot: GlobalSettingsSnapshot,
): Promise<void> {
  for (const key of keys) {
    if (snapshot.has(key)) {
      await pool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
         VALUES ($1, 'global', $2, $3::jsonb, 1)
         ON CONFLICT ("key", "scope", "scope_id")
         DO UPDATE SET "value" = EXCLUDED."value", "version" = "app_setting"."version" + 1, "updated_at" = now()`,
        [key, GLOBAL_SCOPE_ID, JSON.stringify(snapshot.get(key))],
      );
    } else {
      await pool.query(
        `DELETE FROM "app_setting"
         WHERE "key" = $1 AND "scope" = 'global' AND "scope_id" = $2`,
        [key, GLOBAL_SCOPE_ID],
      );
    }
  }
}

async function seedCieloCardOrder(pool: Pool, totalCents = 10_000) {
  const suffix = randomUUID().slice(0, 8);
  const unitRes = await pool.query<{ id: string }>(
    `SELECT id FROM unit WHERE slug = 'km60' LIMIT 1`,
  );
  const unitId = unitRes.rows[0]?.id;
  if (!unitId) {
    throw new Error("Seeded unit km60 not found in database.");
  }

  await pool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES
       ('payments.pix.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
       ('payments.pix.provider', 'global', '00000000-0000-0000-0000-000000000000', '"cielo"'::jsonb, 1),
       ('payments.card.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
       ('payments.card.provider', 'global', '00000000-0000-0000-0000-000000000000', '"cielo"'::jsonb, 1),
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
    [`Cosméticos Cielo E2E ${suffix}`, `cosmeticos-cielo-e2e-${suffix}`],
  );
  const categoryId = catRes.rows[0]!.id;

  const prodRes = await pool.query<{ id: string }>(
    `INSERT INTO product (name, slug, category_id, price_cents, status, description, max_per_cart)
     VALUES ($1, $2, $3, $4, 'published', $5, 10)
     RETURNING id`,
    [
      `Creme Cielo E2E ${suffix}`,
      `creme-cielo-e2e-${suffix}`,
      categoryId,
      totalCents,
      "Creme facial sintético para teste E2E de cartão Cielo Silent Order Post.",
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
       $1, $2, $3, 'Cliente Cielo E2E', $4, '(48) 99988-7766',
       'pickup', 'online', 'AWAITING_PAYMENT', 'not_entered',
       $5, 0, 0, $5, 0,
       $6, $7, now(), $8
     )
     RETURNING id`,
    [
      orderNumber,
      publicId,
      unitId,
      `e2e-cielo-card-${suffix}@example.test`,
      totalCents,
      randomUUID(),
      "c".repeat(64),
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
    [orderId, productId, `Creme Cielo E2E ${suffix}`, totalCents],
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

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken, "utf8").digest();
  await pool.query(
    `INSERT INTO order_access_token (order_id, token_hash, scopes, label, expires_at)
     VALUES ($1, $2, ARRAY['pay', 'view']::text[], 'e2e_cielo_card', $3)`,
    [orderId, tokenHash, expiresAt],
  );

  return { orderId, orderNumber, publicId, rawToken };
}

test.describe("F3c-03: Cielo credit card E2E (/pagar, SOP tokenization, zero PAN/CVV to app, CSP, axe 390x844)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("AC-1..AC-4 & REV-1: declined and approved Cielo card flow via MockCieloServer never sends PAN/CVV to our domain, passes axe 390x844, and restores global app_setting", async ({
    page,
  }) => {
    test.skip(!hasDatabase, "DATABASE_URL not configured");

    const mockCielo: MockCieloServer = await startMockCieloServer();
    const appPort = await findFreePort();
    const appBaseUrl = `http://127.0.0.1:${appPort}`;
    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });
    const prevGlobalSettings = await snapshotGlobalSettings(
      pool,
      CIELO_E2E_GLOBAL_SETTING_KEYS,
    );

    const nextProc: ChildProcess = spawn(
      process.execPath,
      [
        "./node_modules/next/dist/bin/next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        String(appPort),
      ],
      {
        env: {
          ...process.env,
          NEXT_PUBLIC_APP_URL: appBaseUrl,
          FAKE_PAYMENT_ALLOW_LOCAL_E2E: "true",
          CIELO_ENV: "sandbox",
          CIELO_MERCHANT_ID: mockCielo.merchantId,
          CIELO_MERCHANT_KEY: mockCielo.merchantKey,
          CIELO_API_URL: mockCielo.apiUrl,
          CIELO_QUERY_URL: mockCielo.queryUrl,
          CIELO_SOP_URL: mockCielo.sopUrl,
          CIELO_SOP_AUTH_URL: `${mockCielo.sopUrl}/oauth2/token`,
          CIELO_SOP_CLIENT_ID: mockCielo.sopClientId,
          CIELO_SOP_CLIENT_SECRET: mockCielo.sopClientSecret,
        },
        stdio: "ignore",
      },
    );

    try {
      await waitForServerReady(appBaseUrl);
      const seeded = await seedCieloCardOrder(pool, 10_000);

      // Proxy browser SOP POST from the real CSP-allowed Cielo sandbox origin to our local MockCieloServer
      let sopTokenizeCalls = 0;
      await page.route(
        "https://transactionsandbox.pagador.com.br/post/api/public/v1/card",
        async (route) => {
          sopTokenizeCalls += 1;
          const req = route.request();
          const upstream = await fetch(
            `${mockCielo.sopUrl}/post/api/public/v1/card`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: req.postData() ?? "",
            },
          );
          const body = await upstream.text();
          await route.fulfill({
            status: upstream.status,
            contentType: "application/json",
            body,
          });
        },
      );

      // Capture ALL POST requests sent to our application domain and verify ZERO PAN/CVV/holder/expiry
      const syntheticDeclinePan = "4000123456780002";
      const syntheticApprovePan = "4000123456780001";
      const syntheticCvv = "789";
      const appPostBodies: string[] = [];

      page.on("request", (req) => {
        if (req.url().startsWith(appBaseUrl) && req.method() === "POST") {
          const body = req.postData() ?? "";
          appPostBodies.push(body);
          expect(body).not.toContain(syntheticDeclinePan);
          expect(body).not.toContain(syntheticApprovePan);
          expect(body).not.toContain("RawNumber");
          expect(body).not.toContain("SecurityCode");
          expect(body).not.toContain("HolderName");
          expect(body).not.toContain(syntheticCvv);
        }
      });

      // First hit warms proxy CSP snapshot; second hit verifies /pagar CSP contains exact Cielo SOP origins
      await page.goto(`${appBaseUrl}/acesso/${seeded.rawToken}`, {
        waitUntil: "networkidle",
      });
      const pagarRes = await page.reload({ waitUntil: "networkidle" });
      await expect(page).toHaveURL(
        new RegExp(`/pagar/${seeded.publicId}$`),
      );

      const pagarCsp =
        pagarRes?.headers()["content-security-policy"] ??
        pagarRes?.headers()["content-security-policy-report-only"] ??
        "";
      expect(pagarCsp).toContain("https://transaction.pagador.com.br");
      expect(pagarCsp).toContain("https://transactionsandbox.pagador.com.br");
      expect(pagarCsp).toContain("frame-src 'none'");

      // Non-/pagar route MUST NOT include Cielo SOP origins
      const checkoutResp = await fetch(`${appBaseUrl}/checkout`);
      const checkoutCsp =
        checkoutResp.headers.get("content-security-policy") ??
        checkoutResp.headers.get("content-security-policy-report-only") ??
        "";
      expect(checkoutCsp).not.toContain("pagador.com.br");

      // Switch to Cartão de crédito tab and verify CieloCardCapture renders
      await page.getByRole("tab", { name: "Cartão de crédito" }).click();
      await expect(page.getByTestId("cielo-card-capture")).toBeVisible();

      // Axe accessibility check at 390x844
      const axeBefore = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeBefore.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // 1. Declined card (ending 0002) -> generic PT-BR message
      await page.getByLabel("Nome impresso no cartão").fill("MARIA TESTE");
      await page.getByLabel("Número do cartão").fill(syntheticDeclinePan);
      await page.getByLabel("Validade (MM/AAAA)").fill("12/2030");
      await page.getByLabel("CVV").fill(syntheticCvv);
      await page.getByTestId("card-pay-submit").click();

      await expect(page.locator('main [role="alert"]')).toContainText(
        CARD_DECLINED_GENERIC_MESSAGE,
      );

      // 2. Approved card (ending 0001) in 3x -> PAID + redirect to /pedido/[publicId]
      await page.getByTestId("card-installments-select").selectOption("3");
      await page.getByLabel("Nome impresso no cartão").fill("MARIA TESTE");
      await page.getByLabel("Número do cartão").fill(syntheticApprovePan);
      await page.getByLabel("Validade (MM/AAAA)").fill("12/2030");
      await page.getByLabel("CVV").fill(syntheticCvv);
      await page.getByTestId("card-pay-submit").click();

      await expect(
        page.getByRole("heading", { name: "Pagamento confirmado!" }),
      ).toBeVisible();
      await expect(page).toHaveURL(
        new RegExp(`/pedido/${seeded.publicId}$`),
        { timeout: 10_000 },
      );

      expect(sopTokenizeCalls).toBe(2);
      expect(appPostBodies.length).toBeGreaterThanOrEqual(2);
    } finally {
      try {
        await restoreGlobalSettings(
          pool,
          CIELO_E2E_GLOBAL_SETTING_KEYS,
          prevGlobalSettings,
        );
      } finally {
        nextProc.kill();
        await mockCielo.close();
        await pool.end();
      }
    }
  });
});
