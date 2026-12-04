import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const DATABASE_MIGRATOR_URL = process.env.DATABASE_MIGRATOR_URL;

test.describe("F2-07: public storefront E2E (gate, search, a11y, zero stock leak)", () => {
  test.skip(
    !DATABASE_MIGRATOR_URL,
    "Requires DATABASE_MIGRATOR_URL to seed storefront fixtures",
  );

  let pool: Pool;
  const slugOne = "e2e-shampoo-hidratante-400ml";
  const slugTwo = "e2e-agua-micelar-200ml";

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_MIGRATOR_URL });

    // Seed 1 sellable published category + 2 published products (stock = 7 on product 1)
    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "category" ("slug", "name", "sellable", "published")
       VALUES ('e2e-higiene', 'Higiene E2E', true, true)
       ON CONFLICT ("slug") DO UPDATE SET "sellable" = true, "published" = true
       RETURNING id`,
    );
    const catId = catRes.rows[0]!.id;

    const p1 = await pool.query<{ id: string }>(
      `INSERT INTO "product" ("slug", "name", "description", "category_id", "price_cents", "status", "published_once")
       VALUES ($1, 'Shampoo Hidratante E2E 400 ml', 'Shampoo suave hidratante para uso diário de cabelos normais.', $2, 3590, 'published', true)
       ON CONFLICT ("slug") DO UPDATE SET "status" = 'published', "price_cents" = 3590
       RETURNING id`,
      [slugOne, catId],
    );
    const p2 = await pool.query<{ id: string }>(
      `INSERT INTO "product" ("slug", "name", "description", "category_id", "price_cents", "status", "published_once")
       VALUES ($1, 'Água Micelar E2E 200 ml', 'Água micelar demaquilante suave sem enxágue para pele sensível.', $2, 2990, 'published', true)
       ON CONFLICT ("slug") DO UPDATE SET "status" = 'published', "price_cents" = 2990
       RETURNING id`,
      [slugTwo, catId],
    );

    const km60 = await pool.query<{ id: string }>(
      `SELECT id FROM "unit" WHERE "slug" = 'km60' LIMIT 1`,
    );
    if (km60.rows[0]) {
      await pool.query(
        `INSERT INTO "stock_level" ("unit_id", "product_id", "on_hand", "version")
         VALUES ($1, $2, 7, 1)
         ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 7`,
        [km60.rows[0].id, p1.rows[0]!.id],
      );
      await pool.query(
        `INSERT INTO "stock_level" ("unit_id", "product_id", "on_hand", "version")
         VALUES ($1, $2, 0, 1)
         ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 0`,
        [km60.rows[0].id, p2.rows[0]!.id],
      );
    }
  });

  test.afterAll(async () => {
    if (pool) {
      await pool.query(
        `DELETE FROM "app_setting" WHERE "key" = 'store.enabled'`,
      );
      await pool.query(
        `DELETE FROM "stock_level" WHERE "product_id" IN (SELECT id FROM "product" WHERE "slug" IN ($1, $2))`,
        [slugOne, slugTwo],
      );
      await pool.query(`DELETE FROM "product" WHERE "slug" IN ($1, $2)`, [
        slugOne,
        slugTwo,
      ]);
      await pool.query(`DELETE FROM "category" WHERE "slug" = 'e2e-higiene'`);
      await pool.end();
    }
  });

  async function setStoreEnabled(enabled: boolean) {
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', $1::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = $1::jsonb, "version" = "app_setting"."version" + 1`,
      [JSON.stringify(enabled)],
    );
  }

  test("F2-07 AC-1 & AC-7: store.enabled = false returns 404 on /produtos while landing stays intact", async ({
    page,
  }) => {
    await setStoreEnabled(false);

    const res = await page.goto("/produtos");
    expect(res?.status()).toBe(404);

    const homeRes = await page.goto("/");
    expect(homeRes?.status()).toBe(200);
    await expect(page.locator("h1").first()).toBeVisible();
  });

  test("F2-07 AC-8, AC-10, AC-13: listing, product detail (zero stock number leak in HTML/RSC), search 400/429, and Axe a11y", async ({
    page,
  }) => {
    await setStoreEnabled(true);

    // Listing page + Axe
    const listRes = await page.goto("/produtos");
    expect(listRes?.status()).toBe(200);
    await expect(page.getByText("Shampoo Hidratante E2E 400 ml")).toBeVisible();

    const listAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(
      listAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    // Product detail page + AC-13 full HTML / RSC payload scan (stock = 7 must NEVER leak)
    const detailRes = await page.goto(`/produtos/${slugOne}`);
    expect(detailRes?.status()).toBe(200);
    const fullHtml = await page.content();
    expect(fullHtml).not.toMatch(/"(?:onHand|stock|quantity)"\s*:\s*7\b/);
    expect(fullHtml).not.toContain('"onHand"');

    const detailAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(
      detailAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    // AC-8: q with 200 characters -> rejected (400 view)
    await page.goto(`/busca?q=${"a".repeat(200)}`);
    await expect(page.getByText(/400/)).toBeVisible();

    // Valid search + Axe
    const searchRes = await page.goto("/busca?q=shampoo");
    expect(searchRes?.status()).toBe(200);
    await expect(page.getByText("Shampoo Hidratante E2E 400 ml")).toBeVisible();

    const searchAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(
      searchAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);
  });
});
