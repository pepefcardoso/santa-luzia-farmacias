import { createHmac, randomBytes, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { Pool } from "pg";

const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:8025";
const FAKE_WEBHOOK_SECRET =
  process.env.FAKE_PAYMENT_WEBHOOK_SECRET ??
  "dev-fake-payment-webhook-secret-do-not-use-in-prod";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

async function isMailpitReachable(
  request: APIRequestContext,
): Promise<boolean> {
  try {
    const res = await request.get(`${MAILPIT_URL}/api/v1/messages?limit=1`, {
      timeout: 2_000,
    });
    return res.ok();
  } catch {
    return false;
  }
}

async function waitForMailpitMessage(
  request: APIRequestContext,
  predicate: (m: { Subject: string; To?: Array<{ Address: string }> }) => boolean,
  timeoutMs = 20_000,
): Promise<{ ID: string; Subject: string; Text: string; HTML: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const listRes = await request.get(`${MAILPIT_URL}/api/v1/messages?limit=30`);
    if (listRes.ok()) {
      const data = (await listRes.json()) as {
        messages?: Array<{
          ID: string;
          Subject: string;
          To?: Array<{ Address: string }>;
        }>;
      };
      const found = data.messages?.find(predicate);
      if (found) {
        const detailRes = await request.get(
          `${MAILPIT_URL}/api/v1/message/${found.ID}`,
        );
        if (detailRes.ok()) {
          const detail = (await detailRes.json()) as {
            ID: string;
            Subject: string;
            Text?: string;
            HTML?: string;
          };
          return {
            ID: detail.ID,
            Subject: detail.Subject,
            Text: detail.Text ?? "",
            HTML: detail.HTML ?? "",
          };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Timed out waiting for expected Mailpit email.");
}

async function seedAwaitingPaymentOrder(
  pool: Pool,
  options?: { email?: string; totalCents?: number; expiredPix?: boolean },
) {
  const suffix = randomUUID().slice(0, 8);
  const totalCents = options?.totalCents ?? 4_990;
  const contactEmail = options?.email ?? `e2e-pix-${suffix}@example.test`;

  // Ensure unit km60 exists
  const unitRes = await pool.query<{ id: string }>(
    `SELECT id FROM unit WHERE slug = 'km60' LIMIT 1`,
  );
  const unitId = unitRes.rows[0]?.id;
  if (!unitId) {
    throw new Error("Seeded unit km60 not found in database.");
  }

  // Ensure Pix online with fake provider is enabled
  await pool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES
       ('payments.pix.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
       ('payments.pix.provider', 'global', '00000000-0000-0000-0000-000000000000', '"fake"'::jsonb, 1),
       ('payments.pixTtlMinutes', 'global', '00000000-0000-0000-0000-000000000000', '15'::jsonb, 1)
     ON CONFLICT ("key", "scope", "scope_id")
     DO UPDATE SET "value" = EXCLUDED."value", "version" = "app_setting"."version" + 1, "updated_at" = now()`,
  );

  // Create sellable category + product
  const catRes = await pool.query<{ id: string }>(
    `INSERT INTO category (name, slug, sellable, published)
     VALUES ($1, $2, true, true)
     RETURNING id`,
    [`Perfumaria E2E ${suffix}`, `perf-e2e-${suffix}`],
  );
  const categoryId = catRes.rows[0]!.id;

  const prodRes = await pool.query<{ id: string }>(
    `INSERT INTO product (name, slug, category_id, price_cents, status, description, max_per_cart)
     VALUES ($1, $2, $3, $4, 'published', $5, 10)
     RETURNING id`,
    [
      `Hidratante Corporal E2E ${suffix}`,
      `hidratante-e2e-${suffix}`,
      categoryId,
      totalCents,
      "Hidratante corporal dermocosmetico para teste ponta a ponta de pagamento Pix.",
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
       $1, $2, $3, 'Cliente E2E Pix', $4, '(48) 99988-7766',
       'pickup', 'online', 'AWAITING_PAYMENT', 'not_entered',
       $5, 0, 0, $5, 0,
       $6, $7, now(), $8
     )
     RETURNING id`,
    [
      orderNumber,
      publicId,
      unitId,
      contactEmail,
      totalCents,
      randomUUID(),
      "a".repeat(64),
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
    [orderId, productId, `Hidratante Corporal E2E ${suffix}`, totalCents],
  );

  await pool.query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, actor_type)
     VALUES ($1, NULL, 'PENDING_CONFIRMATION', 'customer'),
            ($1, 'PENDING_CONFIRMATION', 'AWAITING_PAYMENT', 'staff')`,
    [orderId],
  );

  // Active stock reservation (required by createPixPayment)
  await pool.query(
    `INSERT INTO stock_reservation (
       unit_id, product_id, qty, reference_type, reference_id, status, expires_at
     )
     VALUES ($1, $2, 1, 'order', $3, 'active', $4)`,
    [unitId, productId, orderId, expiresAt],
  );

  if (options?.expiredPix) {
    await pool.query(
      `INSERT INTO payment (
         order_id, provider, method, status, amount_cents, installments,
         provider_ref, pix_emv, pix_expires_at, idempotency_key
       )
       VALUES (
         $1, 'fake', 'pix', 'EXPIRED', $2, 1,
         $3, '000201EXPIRED', now() - interval '5 minutes', $4
       )`,
      [
        orderId,
        totalCents,
        `fake_expired_${suffix}`,
        `order:${orderId}:pix:expired`,
      ],
    );
  }

  // Enqueue `order.payment_link` email job so the in-process worker mints token + sends to Mailpit
  await pool.query(
    `INSERT INTO job (name, data, status, max_attempts, run_at, dedupe_key)
     VALUES ('notifications.send_email', $1::jsonb, 'pending', 6, now(), $2)`,
    [
      JSON.stringify({
        template: "order.payment_link",
        orderId,
        revision: 0,
      }),
      `email:order.payment_link:${orderId}:0`,
    ],
  );

  return { orderId, orderNumber, publicId, contactEmail, totalCents };
}

test.describe("F3b-02: /pagar/[publicId] Pix flow, zero external requests, and mobile axe", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("F3b-02 AC-5 & AC-10 (unavailable link): invalid /pagar link returns 404 with no-referrer/no-store/noindex and zero serious axe violations", async ({
    page,
  }) => {
    const res = await page.goto("/pagar/nonexistent_link_id_01");
    expect(res?.status()).toBe(404);
    expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
    expect(res?.headers()["cache-control"]).toBe("no-store");
    expect(res?.headers()["x-robots-tag"]).toBe("noindex");

    await expect(
      page.getByRole("heading", { name: "Link de pagamento indisponível" }),
    ).toBeVisible();

    const axeResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(
      axeResults.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);
  });

  test("F3b-02 AC-1, AC-8 & AC-10: email link via Mailpit -> generate Pix -> zero external requests -> webhook PAID -> success -> /pedido -> order.paid email + mobile axe", async ({
    page,
    request,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and DATABASE_MIGRATOR_URL must be set for F3b-02 E2E",
    );
    const mailpitOk = await isMailpitReachable(request);
    test.skip(!mailpitOk, "Mailpit is not reachable at MAILPIT_URL");

    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });
    try {
      const seeded = await seedAwaitingPaymentOrder(pool, { totalCents: 4_990 });

      // 1. Wait for `order.payment_link` email in Mailpit and extract `/acesso/<token>`
      const linkMsg = await waitForMailpitMessage(
        request,
        (m) =>
          m.Subject.includes(seeded.orderNumber) &&
          m.Subject.includes("link para pagamento"),
      );
      const tokenMatch = linkMsg.Text.match(/\/acesso\/([A-Za-z0-9_-]{43})/);
      expect(tokenMatch?.[0]).toBeTruthy();

      // AC-8: Track EVERY network request from the payment page — ZERO external origins allowed
      const externalRequests: string[] = [];
      page.on("request", (req) => {
        const url = req.url();
        if (
          !url.startsWith("http://127.0.0.1:3000") &&
          !url.startsWith("http://localhost:3000") &&
          !url.startsWith("data:") &&
          !url.startsWith("blob:")
        ) {
          externalRequests.push(url);
        }
      });

      // 2. Open `/acesso/<token>` -> redirects to `/pagar/<publicId>` without token in URL
      const navRes = await page.goto(tokenMatch![0]);
      await expect(page).toHaveURL(
        new RegExp(`/pagar/${seeded.publicId}$`),
      );
      expect(page.url()).not.toContain("/acesso/");
      expect(navRes?.headers()["referrer-policy"]).toBe("no-referrer");
      expect(navRes?.headers()["cache-control"]).toBe("no-store");
      expect(navRes?.headers()["x-robots-tag"]).toBe("noindex");

      await expect(
        page.getByRole("heading", { name: `Pedido ${seeded.orderNumber}` }),
      ).toBeVisible();
      await expect(page.getByTestId("pay-order-total")).toContainText("49,90");

      // AC-10 (state 1: initial)
      const axeInitial = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeInitial.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // 3. Click "Gerar Pix" -> local SVG QR + copia e cola + countdown visible
      await page.getByRole("button", { name: "Gerar Pix" }).click();
      const qrImg = page.getByTestId("pix-qr-image");
      await expect(qrImg).toBeVisible({ timeout: 10_000 });
      const qrSrc = await qrImg.getAttribute("src");
      expect(qrSrc?.startsWith("data:image/svg+xml;base64,")).toBe(true);
      await expect(page.getByTestId("pix-countdown")).toBeVisible();
      await expect(page.getByLabel("Código Pix copia e cola")).toBeVisible();

      // AC-10 (state 2: Pix generated)
      const axePending = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axePending.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // 4. Simulate signed webhook from fake provider -> POST /api/webhooks/payments/fake
      const payRowRes = await pool.query<{
        id: string;
        provider_ref: string;
        amount_cents: number;
      }>(
        `SELECT id, provider_ref, amount_cents
         FROM payment
         WHERE order_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [seeded.orderId],
      );
      const payRow = payRowRes.rows[0];
      expect(payRow?.provider_ref).toBeTruthy();
      expect(payRow?.amount_cents).toBe(4_990);

      const rawBody = JSON.stringify({
        id: `evt_e2e_${randomUUID()}`,
        payment_ref: payRow!.provider_ref,
        event_status: "PAID",
        amount_cents: payRow!.amount_cents,
        currency: "BRL",
        occurred_at: new Date().toISOString(),
        simulate_provider_state: true,
      });
      const signature = createHmac("sha256", FAKE_WEBHOOK_SECRET)
        .update(rawBody, "utf8")
        .digest("hex");

      const whRes = await request.post("/api/webhooks/payments/fake", {
        data: rawBody,
        headers: {
          "content-type": "application/json",
          "x-fake-payment-signature": signature,
        },
      });
      expect(whRes.status()).toBe(200);

      // 5. Polling detects PAID -> shows success -> redirects to /pedido/[publicId]
      await expect(
        page.getByRole("heading", { name: "Pagamento confirmado!" }),
      ).toBeVisible({ timeout: 15_000 });

      // AC-10 (state 3: success)
      const axeSuccess = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeSuccess.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      await expect(page).toHaveURL(
        new RegExp(`/pedido/${seeded.publicId}$`),
        { timeout: 10_000 },
      );
      await expect(
        page.getByText("Pagamento confirmado", { exact: true }).first(),
      ).toBeVisible();

      // 6. Verify `order.paid` email arrived in Mailpit
      const paidMsg = await waitForMailpitMessage(
        request,
        (m) =>
          m.Subject.includes(seeded.orderNumber) &&
          m.Subject.includes("Pagamento confirmado"),
      );
      expect(paidMsg.Text).toContain(seeded.orderNumber);

      // AC-8: Strictly ZERO requests to any external origin
      expect(externalRequests).toEqual([]);
    } finally {
      await pool.end();
    }
  });

  test("F3b-02 AC-10 (expired Pix state): renders expired Pix state with 'Gerar novo Pix' and zero serious axe violations at 390x844", async ({
    page,
    request,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and DATABASE_MIGRATOR_URL must be set for F3b-02 E2E",
    );
    const mailpitOk = await isMailpitReachable(request);
    test.skip(!mailpitOk, "Mailpit is not reachable at MAILPIT_URL");

    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });
    try {
      const seeded = await seedAwaitingPaymentOrder(pool, {
        totalCents: 3_250,
        expiredPix: true,
      });

      const linkMsg = await waitForMailpitMessage(
        request,
        (m) =>
          m.Subject.includes(seeded.orderNumber) &&
          m.Subject.includes("link para pagamento"),
      );
      const tokenMatch = linkMsg.Text.match(/\/acesso\/([A-Za-z0-9_-]{43})/);
      expect(tokenMatch?.[0]).toBeTruthy();

      await page.goto(tokenMatch![0]);
      await expect(page).toHaveURL(new RegExp(`/pagar/${seeded.publicId}$`));
      await expect(
        page.getByRole("heading", { name: "Código Pix expirado" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Gerar novo Pix" }),
      ).toBeVisible();

      const axeExpired = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        axeExpired.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);
    } finally {
      await pool.end();
    }
  });
});
