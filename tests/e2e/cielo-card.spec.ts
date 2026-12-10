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

test.describe("F3c-04: Cielo SOP official self-hosted script E2E (AC-2..AC-5, AC-7, axe 390x844)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("AC-2, AC-3, AC-4, AC-5, AC-7 & REV-1: official SOP script sends form-urlencoded to Cielo, never sends PAN/CVV to app, handles errors/malformed token/script load failure, passes axe 390x844, and restores app_setting", async ({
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
          CIELO_SOP_PROVIDER: "braspag",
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

      // Synthetic Luhn-valid and Luhn-invalid numbers (NEVER real cards or Cielo doc test cards)
      const syntheticDeclinePan = "4000000000000002";
      const syntheticApprovePanSpaced = "4000 0000 0001 0001";
      const syntheticApprovePanDigits = "4000000000010001";
      const syntheticInvalidLuhnPan = "4000000000000009";
      const syntheticCvv = "789";
      const syntheticAccentedHolder = "Mônica D'Ávila";
      const rawScriptErrorMarker = "RAW_CIELO_INTERNAL_DETAIL_DO_NOT_EXPOSE";

      type SopMockMode = "proxy" | "http400" | "http500" | "malformedToken";
      let sopMockMode: SopMockMode = "proxy";
      let sopTokenizeCalls = 0;
      const sopRequests: Array<{
        method: string;
        url: string;
        contentType: string;
        accept: string;
        body: string;
      }> = [];
      const issuedTokens: string[] = [];

      // AC-3: Intercept the REAL sandbox connect-src origin used by silentorderpost-1.0.min.js
      await page.route(
        "https://transactionsandbox.pagador.com.br/post/api/public/v1/card",
        async (route) => {
          const req = route.request();
          const headers = req.headers();
          const contentType = (headers["content-type"] ?? "").toLowerCase();
          const accept = (headers["accept"] ?? "").toLowerCase();
          const body = req.postData() ?? "";

          sopTokenizeCalls += 1;
          sopRequests.push({
            method: req.method(),
            url: req.url(),
            contentType,
            accept,
            body,
          });

          // Regression guard (AC-3): reject application/json with 415
          if (contentType.includes("application/json")) {
            await route.fulfill({
              status: 415,
              contentType: "application/json",
              body: JSON.stringify({ Message: "Unsupported Media Type" }),
            });
            return;
          }

          expect(req.method()).toBe("POST");
          expect(contentType).toContain("application/x-www-form-urlencoded");
          expect(accept).toContain("application/json");

          if (sopMockMode === "http400") {
            await route.fulfill({
              status: 400,
              contentType: "application/json",
              body: JSON.stringify({ Message: rawScriptErrorMarker }),
            });
            return;
          }

          if (sopMockMode === "http500") {
            await route.fulfill({
              status: 503,
              contentType: "application/json",
              body: JSON.stringify({ Message: rawScriptErrorMarker }),
            });
            return;
          }

          if (sopMockMode === "malformedToken") {
            await route.fulfill({
              status: 201,
              contentType: "application/json",
              body: JSON.stringify({ PaymentToken: "bad" }),
            });
            return;
          }

          const upstream = await fetch(
            `${mockCielo.sopUrl}/post/api/public/v1/card`,
            {
              method: "POST",
              headers: {
                "content-type": "application/x-www-form-urlencoded",
                accept: "application/json",
              },
              body,
            },
          );
          const respText = await upstream.text();
          try {
            const parsed = JSON.parse(respText) as { PaymentToken?: string };
            if (parsed.PaymentToken) {
              issuedTokens.push(parsed.PaymentToken);
            }
          } catch {
            // ignore
          }
          await route.fulfill({
            status: upstream.status,
            contentType: "application/json",
            body: respText,
          });
        },
      );

      // AC-2: Capture ALL requests to our domain and assert ZERO PAN/CVV/expiry/holder in URL, headers, or body
      const appPostBodies: string[] = [];
      const consoleMessages: string[] = [];
      page.on("console", (msg) => {
        consoleMessages.push(msg.text());
      });

      page.on("request", (req) => {
        if (req.url().startsWith(appBaseUrl)) {
          const serializedHeaders = JSON.stringify(req.headers());
          const body = req.postData() ?? "";
          const combined = `${req.url()}\n${serializedHeaders}\n${body}`;
          for (const forbidden of [
            syntheticDeclinePan,
            syntheticApprovePanDigits,
            syntheticInvalidLuhnPan,
            syntheticCvv,
            "RawNumber",
            "SecurityCode",
            "HolderName",
            "Monica D Avila",
            syntheticAccentedHolder,
          ]) {
            expect(combined).not.toContain(forbidden);
          }
          if (req.method() === "POST") {
            appPostBodies.push(body);
          }
        }
      });

      // AC-4: First hit warms proxy CSP snapshot; reload verifies /pagar CSP contains single Cielo sandbox origin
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
      expect(pagarCsp).toContain(
        "connect-src 'self' https://transactionsandbox.pagador.com.br;",
      );
      expect(pagarCsp).not.toContain("https://transaction.pagador.com.br");
      expect(pagarCsp).toMatch(
        /script-src 'self' 'nonce-[^']+' 'strict-dynamic';/,
      );
      expect(pagarCsp).toContain("frame-src 'none'");
      expect(pagarCsp).not.toContain("*");

      // AC-4: Non-/pagar route MUST NOT include Cielo SOP origins
      const checkoutResp = await fetch(`${appBaseUrl}/checkout`);
      const checkoutCsp =
        checkoutResp.headers.get("content-security-policy") ??
        checkoutResp.headers.get("content-security-policy-report-only") ??
        "";
      expect(checkoutCsp).not.toContain("pagador.com.br");
      expect(checkoutCsp).not.toContain("cieloecommerce.cielo.com.br");

      // Switch to Cartão de crédito tab
      await page.getByRole("tab", { name: "Cartão de crédito" }).click();
      await expect(page.getByTestId("cielo-card-capture")).toBeVisible();

      // Confirm self-hosted SOP script loaded cleanly
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              typeof (window as unknown as Record<string, unknown>)
                .bpSop_silentOrderPost,
          ),
        )
        .toBe("function");

      // AC-5: Card inputs have NO `name` attribute and live outside any `<form action>`
      const inputAudit = await page.evaluate(() => {
        const container = document.querySelector(
          '[data-testid="cielo-card-capture"]',
        );
        if (!container) return null;
        const inputs = Array.from(container.querySelectorAll("input"));
        return {
          count: inputs.length,
          anyWithName: inputs.some((el) => el.hasAttribute("name")),
          insideFormWithAction: Boolean(container.closest("form[action]")),
        };
      });
      expect(inputAudit).toEqual({
        count: 8, // 4 visible + 4 hidden .bp-sop-* mirrors
        anyWithName: false,
        insideFormWithAction: false,
      });

      // Axe accessibility check at 390x844
      const axeBefore = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeBefore.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // Helper to fill card inputs
      async function fillCard(params: {
        holder: string;
        number: string;
        exp: string;
        cvv: string;
      }) {
        await page.getByLabel("Nome impresso no cartão").fill(params.holder);
        await page.getByLabel("Número do cartão").fill(params.number);
        await page.getByLabel("Validade (MM/AAAA)").fill(params.exp);
        await page.getByLabel("CVV").fill(params.cvv);
      }

      async function expectAllCardInputsCleared() {
        await expect(page.getByLabel("Nome impresso no cartão")).toHaveValue("");
        await expect(page.getByLabel("Número do cartão")).toHaveValue("");
        await expect(page.getByLabel("Validade (MM/AAAA)")).toHaveValue("");
        await expect(page.getByLabel("CVV")).toHaveValue("");
      }

      // AC-7 (onInvalid via Luhn failure): generic PT-BR message, zero requests to Cielo/server, inputs cleared
      const sopCallsBeforeInvalid = sopTokenizeCalls;
      const appPostsBeforeInvalid = appPostBodies.length;
      await fillCard({
        holder: syntheticAccentedHolder,
        number: syntheticInvalidLuhnPan,
        exp: "12/30",
        cvv: syntheticCvv,
      });
      await page.getByTestId("card-pay-submit").click();
      await expect(page.getByTestId("cielo-card-local-error")).toContainText(
        "Confira os dados informados no cartão",
      );
      expect(sopTokenizeCalls).toBe(sopCallsBeforeInvalid);
      expect(appPostBodies.length).toBe(appPostsBeforeInvalid);
      await expectAllCardInputsCleared();

      // AC-7 (400 from Cielo): generic PT-BR message without leaking raw script error, inputs cleared
      sopMockMode = "http400";
      await fillCard({
        holder: "MARIA TESTE",
        number: syntheticDeclinePan,
        exp: "12/2030",
        cvv: syntheticCvv,
      });
      await page.getByTestId("card-pay-submit").click();
      await expect(page.getByTestId("cielo-card-local-error")).toContainText(
        "Não foi possível validar os dados do cartão",
      );
      await expect(page.locator("main")).not.toContainText(rawScriptErrorMarker);
      await expectAllCardInputsCleared();

      // AC-7 (5xx from Cielo): generic PT-BR unavailable message, inputs cleared
      sopMockMode = "http500";
      await fillCard({
        holder: "MARIA TESTE",
        number: syntheticDeclinePan,
        exp: "12/2030",
        cvv: syntheticCvv,
      });
      await page.getByTestId("card-pay-submit").click();
      await expect(page.getByTestId("cielo-card-local-error")).toContainText(
        "Serviço de pagamento com cartão temporariamente indisponível",
      );
      await expect(page.locator("main")).not.toContainText(rawScriptErrorMarker);
      await expectAllCardInputsCleared();

      // AC-7 (malformed PaymentToken in onSuccess): generic error, NOTHING sent to server
      sopMockMode = "malformedToken";
      const appPostsBeforeMalformed = appPostBodies.length;
      await fillCard({
        holder: "MARIA TESTE",
        number: syntheticDeclinePan,
        exp: "12/2030",
        cvv: syntheticCvv,
      });
      await page.getByTestId("card-pay-submit").click();
      await expect(page.getByTestId("cielo-card-local-error")).toContainText(
        "Não foi possível processar os dados do cartão",
      );
      expect(appPostBodies.length).toBe(appPostsBeforeMalformed);
      await expectAllCardInputsCleared();

      // Axe check in error state at 390x844
      const axeError = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeError.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // Back to proxy mode: 1. Declined card (ending 0002) -> generic PT-BR message
      sopMockMode = "proxy";
      await fillCard({
        holder: "MARIA TESTE",
        number: syntheticDeclinePan,
        exp: "12/2030",
        cvv: syntheticCvv,
      });
      await page.getByTestId("card-pay-submit").click();
      await expect(page.locator('main [role="alert"]').first()).toContainText(
        CARD_DECLINED_GENERIC_MESSAGE,
      );
      await expectAllCardInputsCleared();

      // 2. Approved card (spaced PAN + accented holder + MM/YY) in 3x -> PAID + redirect to /pedido/[publicId]
      await page.getByTestId("card-installments-select").selectOption("3");
      await fillCard({
        holder: syntheticAccentedHolder,
        number: syntheticApprovePanSpaced,
        exp: "12/30",
        cvv: syntheticCvv,
      });
      await page.getByTestId("card-pay-submit").click();

      await expect(
        page.getByRole("heading", { name: "Pagamento confirmado!" }),
      ).toBeVisible();
      await expect(page).toHaveURL(
        new RegExp(`/pedido/${seeded.publicId}$`),
        { timeout: 10_000 },
      );

      // AC-3: Verify normalized form-urlencoded body sent by official script to Cielo
      const lastSopReq = sopRequests[sopRequests.length - 1]!;
      expect(lastSopReq.method).toBe("POST");
      expect(lastSopReq.contentType).toContain(
        "application/x-www-form-urlencoded",
      );
      const sentParams = new URLSearchParams(lastSopReq.body);
      expect(sentParams.get("HolderName")).toBe("Monica D Avila");
      expect(sentParams.get("RawNumber")).toBe(syntheticApprovePanDigits);
      expect(sentParams.get("Expiration")).toBe("12/2030");
      expect(sentParams.get("SecurityCode")).toBe(syntheticCvv);
      expect(sentParams.get("AccessToken")).toBe("TESTTESTTESTTEST");

      // AC-5: Console, localStorage, and sessionStorage contain ZERO PAN, CVV, token, or raw script error
      const storageDump = await page.evaluate(() =>
        JSON.stringify({
          local: Object.entries(window.localStorage),
          session: Object.entries(window.sessionStorage),
        }),
      );
      const clientArtifacts = `${consoleMessages.join("\n")}\n${storageDump}`;
      for (const secret of [
        syntheticDeclinePan,
        syntheticApprovePanDigits,
        syntheticCvv,
        rawScriptErrorMarker,
        ...issuedTokens,
      ]) {
        expect(clientArtifacts).not.toContain(secret);
      }
      expect(clientArtifacts).not.toContain("Content Security Policy");

      // AC-7 (script failed to load): block /vendor/cielo/silentorderpost-1.0.min.js -> generic message + Pix fallback
      const seeded2 = await seedCieloCardOrder(pool, 5_000);
      await page.route("**/vendor/cielo/silentorderpost-1.0.min.js", (route) =>
        route.abort(),
      );
      await page.goto(`${appBaseUrl}/acesso/${seeded2.rawToken}`, {
        waitUntil: "networkidle",
      });
      await page.getByRole("tab", { name: "Cartão de crédito" }).click();
      await expect(page.getByTestId("cielo-card-unavailable")).toContainText(
        "Não foi possível carregar o módulo de pagamento com cartão",
      );
      await page.getByTestId("cielo-fallback-pix").click();
      await expect(
        page.getByRole("heading", { name: "Pagar com Pix" }),
      ).toBeVisible();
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
