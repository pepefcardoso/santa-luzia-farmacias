import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const DATABASE_MIGRATOR_URL = process.env.DATABASE_MIGRATOR_URL;

const VIEWPORTS = [
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "desktop-1280x800", width: 1280, height: 800 },
] as const;

test.describe("F3a-03: cart and checkout E2E (guest, authenticated, axe a11y)", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !DATABASE_MIGRATOR_URL,
    "Requires DATABASE_MIGRATOR_URL to seed cart/checkout fixtures",
  );

  let pool: Pool;
  const runId = randomUUID().slice(0, 8);
  const prodSlug = `e2e-f3a03-protetor-${runId}`;
  const catSlug = `e2e-f3a03-perfumaria-${runId}`;
  let km60UnitId = "";
  let seededProductId = "";

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_MIGRATOR_URL });

    const km60Res = await pool.query<{ id: string }>(
      `SELECT id FROM "unit" WHERE "slug" = 'km60' LIMIT 1`,
    );
    km60UnitId = km60Res.rows[0]!.id;

    // Enable store.enabled globally & checkout.enabled on km60
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'true'::jsonb, "version" = "app_setting"."version" + 1`,
    );
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'true'::jsonb, "version" = "app_setting"."version" + 1`,
      [km60UnitId],
    );
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('unit.temporarilyClosed', 'unit', $1, 'false'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'false'::jsonb, "version" = "app_setting"."version" + 1`,
      [km60UnitId],
    );
    // Raise maxOpenPerCustomer for E2E runs
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('orders.maxOpenPerCustomer', 'global', '00000000-0000-0000-0000-000000000000', '20'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = '20'::jsonb, "version" = "app_setting"."version" + 1`,
    );

    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "category" ("slug", "name", "sellable", "published")
       VALUES ($1, 'Perfumaria F3a-03', true, true)
       ON CONFLICT ("slug") DO UPDATE SET "sellable" = true, "published" = true
       RETURNING id`,
      [catSlug],
    );
    const catId = catRes.rows[0]!.id;

    const prodRes = await pool.query<{ id: string }>(
      `INSERT INTO "product" ("slug", "name", "description", "category_id", "price_cents", "max_per_cart", "status", "published_once")
       VALUES ($1, 'Protetor Solar F3a-03 FPS 50', 'Protetor solar facial toque seco uso diário.', $2, 5490, 5, 'published', true)
       ON CONFLICT ("slug") DO UPDATE SET "status" = 'published', "price_cents" = 5490, "max_per_cart" = 5
       RETURNING id`,
      [prodSlug, catId],
    );
    seededProductId = prodRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "stock_level" ("unit_id", "product_id", "on_hand", "version")
       VALUES ($1, $2, 15, 1)
       ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 15`,
      [km60UnitId, seededProductId],
    );
  });

  test.afterAll(async () => {
    if (pool) {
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

  for (const vp of VIEWPORTS) {
    test(`AC-8 & AC-10 (${vp.name}): add to cart, adjust qty, axe a11y on /carrinho and /checkout, guest checkout -> /pedido/[publicId]`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });

      // Clear checkout rate limits between viewport runs
      await pool.query(
        `DELETE FROM "rate_limit" WHERE "key" LIKE 'checkout_%' OR "key" LIKE 'quote_cart:%'`,
      );

      // 1. Open product page and add to cart
      await page.goto(`/produtos/${prodSlug}`);
      const addBtn = page
        .getByRole("button", { name: /Adicionar Protetor Solar F3a-03 FPS 50 ao carrinho/i })
        .first();
      await expect(addBtn).toBeVisible();
      await addBtn.click();

      await expect(page.getByTestId("mini-cart-count")).toHaveText("1");

      // 2. Visit /carrinho, verify axe a11y (AC-10), and adjust quantity
      await page.goto("/carrinho");
      await expect(
        page.getByRole("heading", { name: "Seu carrinho" }),
      ).toBeVisible();
      await expect(
        page.getByText("Protetor Solar F3a-03 FPS 50"),
      ).toBeVisible();

      const cartAxe = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        cartAxe.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      await page
        .getByRole("button", { name: /Aumentar quantidade de Protetor Solar F3a-03 FPS 50/i })
        .click();
      await expect(page.getByTestId("mini-cart-count")).toHaveText("2");

      // 3. Go to /checkout, verify axe a11y (AC-10), fill guest form and submit
      await page.getByRole("link", { name: "Ir para o checkout" }).click();
      await expect(page).toHaveURL(/\/checkout$/);
      await expect(
        page.getByRole("heading", { name: "Finalizar pedido" }),
      ).toBeVisible();
      await expect(page.getByText("Em breve", { exact: true })).toBeVisible();
      await expect(
        page.getByText(/Não informe dados de saúde/i),
      ).toBeVisible();

      const checkoutAxe = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      expect(
        checkoutAxe.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      const suffix = randomUUID().slice(0, 8);
      await page.locator("#checkout-name").fill(`Convidado ${suffix}`);
      await page
        .locator("#checkout-email")
        .fill(`e2e-f3a03-guest-${suffix}@example.test`);
      await page.locator("#checkout-phone").fill("(48) 99999-1234");
      await page.locator("#checkout-note").fill("Retirada na loja");
      await page.locator("#checkout-accept-terms").check();

      await page
        .getByRole("button", { name: "Enviar pedido para confirmação" })
        .click();

      // 4. Redirects to /pedido/[publicId] with view cookie set
      await expect(page).toHaveURL(/\/pedido\/[A-Za-z0-9_-]{16,40}$/, {
        timeout: 15_000,
      });
      await expect(
        page.getByRole("heading", { name: /Pedido SL-/i }),
      ).toBeVisible();
    });
  }

  test("AC-8 (authenticated customer): prefilled contact checkout -> /pedido/[publicId]", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await pool.query(
      `DELETE FROM "rate_limit" WHERE "key" LIKE 'checkout_%' OR "key" LIKE 'quote_cart:%'`,
    );

    const suffix = randomUUID().slice(0, 8);
    const email = `e2e-f3a03-cust-${suffix}@example.test`;
    const password = `SenhaE2E!${suffix}99`;
    const name = `Cliente Logado ${suffix}`;

    // 1. Register customer, mark email verified in DB, and sign in
    await page.goto("/conta/cadastrar");
    await page.locator("#signup-name").fill(name);
    await page.locator("#signup-email").fill(email);
    await page.locator("#signup-password").fill(password);
    await page.locator("#signup-accept-terms").check();
    await page.getByRole("button", { name: "Criar conta" }).click();
    await expect(page.getByRole("status")).toContainText("link de confirmação");

    await pool.query(
      `UPDATE "customer_user" SET "email_verified" = true WHERE "email" = $1`,
      [email],
    );

    await page.goto("/conta/entrar");
    await page.getByRole("textbox", { name: "E-mail" }).fill(email);
    await page.getByLabel("Senha").fill(password);
    await page.getByRole("button", { name: "Entrar" }).click();
    await expect(page).toHaveURL(/\/conta$/);

    // 2. Add product to cart and open /checkout
    await page.goto(`/produtos/${prodSlug}`);
    await page
      .getByRole("button", { name: /Adicionar Protetor Solar F3a-03 FPS 50 ao carrinho/i })
      .first()
      .click();

    await page.goto("/checkout");
    await expect(page.locator("#checkout-name")).toHaveValue(name);
    await expect(page.locator("#checkout-email")).toHaveValue(email);

    await page.locator("#checkout-phone").fill("(48) 99999-5678");
    await page.locator("#checkout-accept-terms").check();
    await page
      .getByRole("button", { name: "Enviar pedido para confirmação" })
      .click();

    await expect(page).toHaveURL(/\/pedido\/[A-Za-z0-9_-]{16,40}$/, {
      timeout: 15_000,
    });
    await expect(
      page.getByRole("heading", { name: /Pedido SL-/i }),
    ).toBeVisible();
  });
});
