import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const DATABASE_MIGRATOR_URL = process.env.DATABASE_MIGRATOR_URL;
const GLOBAL_SCOPE_ID = "00000000-0000-0000-0000-000000000000";

async function upsertSetting(
  pool: Pool,
  key: string,
  value: unknown,
  scope: "global" | "unit" = "global",
  scopeId: string = GLOBAL_SCOPE_ID,
) {
  await pool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES ($1, $2, $3, $4::jsonb, 1)
     ON CONFLICT ("key", "scope", "scope_id")
     DO UPDATE SET "value" = EXCLUDED."value", "version" = "app_setting"."version" + 1`,
    [key, scope, scopeId, JSON.stringify(value)],
  );
}

test.describe("WS3: V1 feature-flag matrix on /checkout at 390x844 with axe", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !DATABASE_MIGRATOR_URL,
    "Requires DATABASE_MIGRATOR_URL to seed V1 flag matrix fixtures",
  );

  let pool: Pool;
  const runId = randomUUID().slice(0, 8);
  const prodSlug = `e2e-ws3-shampoo-${runId}`;
  const catSlug = `e2e-ws3-higiene-${runId}`;
  let morrotesUnitId = "";
  let seededProductId = "";

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_MIGRATOR_URL });

    const unitRes = await pool.query<{ id: string }>(
      `SELECT id FROM "unit" WHERE "slug" = 'morrotes' LIMIT 1`,
    );
    morrotesUnitId = unitRes.rows[0]!.id;

    // Ensure Morrotes has coordinates so delivery eligibility can be toggled cleanly
    await pool.query(
      `UPDATE "unit_profile"
       SET "lat" = COALESCE("lat", -28.4812), "lng" = COALESCE("lng", -49.0069)
       WHERE "unit_id" = $1`,
      [morrotesUnitId],
    );

    await upsertSetting(pool, "store.enabled", true);
    await upsertSetting(pool, "checkout.enabled", true, "unit", morrotesUnitId);
    await upsertSetting(
      pool,
      "unit.temporarilyClosed",
      false,
      "unit",
      morrotesUnitId,
    );
    await upsertSetting(pool, "orders.maxOpenPerCustomer", 20);
    await upsertSetting(pool, "payment.payAtStoreEnabled", true);
    await upsertSetting(pool, "payments.pix.enabled", false);
    await upsertSetting(pool, "payments.card.enabled", false);
    await upsertSetting(pool, "delivery.enabled", false, "unit", morrotesUnitId);

    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "category" ("slug", "name", "sellable", "published")
       VALUES ($1, 'Higiene WS3', true, true)
       ON CONFLICT ("slug") DO UPDATE SET "sellable" = true, "published" = true
       RETURNING id`,
      [catSlug],
    );

    const prodRes = await pool.query<{ id: string }>(
      `INSERT INTO "product" ("slug", "name", "description", "category_id", "price_cents", "max_per_cart", "status", "published_once")
       VALUES ($1, 'Shampoo Suave WS3 200ml', 'Shampoo cosmético de uso diário.', $2, 3290, 5, 'published', true)
       ON CONFLICT ("slug") DO UPDATE SET "status" = 'published', "price_cents" = 3290
       RETURNING id`,
      [prodSlug, catRes.rows[0]!.id],
    );
    seededProductId = prodRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "stock_level" ("unit_id", "product_id", "on_hand", "version")
       VALUES ($1, $2, 15, 1)
       ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 15`,
      [morrotesUnitId, seededProductId],
    );
  });

  test.afterAll(async () => {
    if (pool) {
      await upsertSetting(pool, "payment.payAtStoreEnabled", true);
      await upsertSetting(pool, "payments.pix.enabled", false);
      await upsertSetting(pool, "payments.card.enabled", false);
      await upsertSetting(
        pool,
        "delivery.enabled",
        false,
        "unit",
        morrotesUnitId,
      );
      await pool.query(
        `DELETE FROM "rate_limit" WHERE "key" LIKE 'checkout_%' OR "key" LIKE 'quote_cart:%'`,
      );
      await pool.query(
        `UPDATE "product" SET "status" = 'draft' WHERE "slug" = $1`,
        [prodSlug],
      );
      await pool.query(
        `UPDATE "category" SET "published" = false WHERE "slug" = $1`,
        [catSlug],
      );
      await pool.end();
    }
  });

  async function seedCartAndOpenCheckout(
    page: import("@playwright/test").Page,
  ) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/produtos/${prodSlug}`);
    await page.evaluate(
      ({ productId }) => {
        window.localStorage.setItem(
          "sl_cart_v1",
          JSON.stringify({
            unitSlug: "morrotes",
            items: [{ productId, qty: 1 }],
          }),
        );
      },
      { productId: seededProductId },
    );
    await page.goto("/checkout");
    await expect(
      page.getByRole("heading", { name: /Finalizar pedido/i }),
    ).toBeVisible();
  }

  test("WS3 matrix [all off]: pay-in-store pickup only, end-to-end order has no payment links, axe clean at 390x844", async ({
    page,
  }) => {
    await upsertSetting(pool, "payments.pix.enabled", false);
    await upsertSetting(pool, "payments.card.enabled", false);
    await upsertSetting(pool, "delivery.enabled", false, "unit", morrotesUnitId);
    await pool.query(
      `DELETE FROM "rate_limit" WHERE "key" LIKE 'checkout_%' OR "key" LIKE 'quote_cart:%'`,
    );

    await seedCartAndOpenCheckout(page);

    await expect(
      page.locator('input[name="fulfillmentType"][value="pickup"]'),
    ).toBeEnabled();
    await expect(
      page.locator('input[name="fulfillmentType"][value="delivery"]'),
    ).toBeDisabled();
    await expect(
      page.locator('input[name="paymentMode"][value="pay_at_store"]'),
    ).toBeVisible();
    await expect(
      page.locator('input[name="paymentMode"][value="online"]'),
    ).toHaveCount(0);

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    const serious = axe.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious).toEqual([]);

    // Complete pay-in-store order end to end
    await page.getByLabel(/Nome completo/i).fill("Cliente Piloto Morrotes");
    await page.locator("#checkout-email").fill(`ws3-${runId}@example.test`);
    await page.getByLabel(/Telefone/i).fill("(48) 99999-1234");
    await page.locator("#checkout-accept-terms").check();
    await page.getByRole("button", { name: /Enviar pedido/i }).click();

    await page.waitForURL(/\/pedido\/[A-Za-z0-9_-]+/);
    await expect(page.locator('a[href*="/pagar/"]')).toHaveCount(0);
  });

  test("WS3 matrix [pix on, delivery off]: shows online payment option, hides delivery, axe clean at 390x844", async ({
    page,
  }) => {
    await upsertSetting(pool, "payments.pix.enabled", true);
    await upsertSetting(pool, "payments.card.enabled", false);
    await upsertSetting(pool, "delivery.enabled", false, "unit", morrotesUnitId);

    await seedCartAndOpenCheckout(page);

    await expect(
      page.locator('input[name="paymentMode"][value="pay_at_store"]'),
    ).toBeVisible();
    await expect(
      page.locator('input[name="paymentMode"][value="online"]'),
    ).toBeVisible();
    await expect(
      page.locator('input[name="fulfillmentType"][value="delivery"]'),
    ).toBeDisabled();

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    const serious = axe.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious).toEqual([]);
  });

  test("WS3 matrix [pix on, delivery on]: shows delivery option alongside pickup, axe clean at 390x844", async ({
    page,
  }) => {
    await upsertSetting(pool, "payments.pix.enabled", true);
    await upsertSetting(pool, "payments.card.enabled", false);
    await upsertSetting(pool, "delivery.enabled", true, "unit", morrotesUnitId);

    await seedCartAndOpenCheckout(page);

    await expect(
      page.locator('input[name="fulfillmentType"][value="pickup"]'),
    ).toBeEnabled();
    await expect(
      page.locator('input[name="fulfillmentType"][value="delivery"]'),
    ).toBeEnabled();
    await expect(
      page.locator('input[name="paymentMode"][value="online"]'),
    ).toBeVisible();

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    const serious = axe.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious).toEqual([]);
  });

  test("FX4 matrix [all payment methods off]: hides pay_at_store and blocks checkout", async ({
    page,
  }) => {
    await upsertSetting(pool, "payment.payAtStoreEnabled", false);
    await upsertSetting(pool, "payments.pix.enabled", false);
    await upsertSetting(pool, "payments.card.enabled", false);
    await upsertSetting(pool, "delivery.enabled", false, "unit", morrotesUnitId);

    await seedCartAndOpenCheckout(page);

    await expect(
      page.locator('input[name="paymentMode"][value="pay_at_store"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('input[name="paymentMode"][value="online"]'),
    ).toHaveCount(0);
    await expect(
      page.getByText(/Nenhuma forma de pagamento está habilitada/i),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Enviar pedido/i }),
    ).toBeDisabled();

    // Restore for any subsequent tests
    await upsertSetting(pool, "payment.payAtStoreEnabled", true);
  });
});
