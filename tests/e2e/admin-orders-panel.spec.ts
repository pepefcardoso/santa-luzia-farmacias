import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import * as OTPAuth from "otpauth";
import { Pool } from "pg";

const hasDatabase = Boolean(
  process.env.DATABASE_URL &&
    process.env.DATABASE_MIGRATOR_URL &&
    process.env.AUTH_STAFF_SECRET,
);

async function signInNewAdmin(page: Page) {
  const suffix = randomUUID().slice(0, 8);
  const email = `e2e-orders-admin-${suffix}@example.test`;
  const password = `OrdersAdmin!${suffix}99`;
  const name = `Admin Pedidos ${suffix}`;

  const stdout = execFileSync(
    process.execPath,
    [
      "./node_modules/tsx/dist/cli.mjs",
      "--conditions=react-server",
      "scripts/create-admin.ts",
      "--email",
      email,
      "--force",
    ],
    { encoding: "utf8", env: process.env },
  ).trim();

  const inviteUrl = new URL(stdout.split(/\r?\n/).pop() ?? "");
  await page.goto(`${inviteUrl.pathname}${inviteUrl.search}`);
  await page.getByLabel("Nome completo").fill(name);
  await page.getByLabel("Senha (mínimo de 12 caracteres)").fill(password);
  await page
    .getByRole("button", { name: "Aceitar convite e continuar" })
    .click();

  await expect(page).toHaveURL(/\/admin\/2fa\/setup$/);
  await page
    .getByLabel("Confirme sua senha para gerar a chave 2FA")
    .fill(password);
  await page
    .getByRole("button", { name: "Gerar chave do autenticador" })
    .click();

  const totpUri =
    (await page.getByTestId("totp-uri").textContent())?.trim() ?? "";
  const code = OTPAuth.URI.parse(totpUri).generate();
  await page
    .getByLabel("3. Digite o código de 6 dígitos do autenticador")
    .fill(code);
  await page.getByRole("button", { name: "Ativar 2FA e entrar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

async function seedPendingOrder(
  pool: Pool,
  unitId: string,
  productId: string,
  productName: string,
  ean: string,
  qty: number,
  unitPriceCents: number,
) {
  const seqRes = await pool.query<{ seq: string }>(
    `SELECT nextval('public.order_number_seq')::text AS seq`,
  );
  const orderNumber = `SL-${String(seqRes.rows[0]!.seq).padStart(6, "0")}`;
  const publicId = randomBytes(16).toString("base64url");
  const totalCents = unitPriceCents * qty;

  const orderRes = await pool.query<{ id: string }>(
    `INSERT INTO "order" (
       "number", "public_id", "unit_id", "contact_name", "contact_email", "contact_phone",
       "fulfillment_type", "payment_mode", "status", "fiscal_status",
       "subtotal_cents", "discount_cents", "shipping_cents", "total_cents", "refunded_cents",
       "idempotency_key", "request_hash"
     )
     VALUES (
       $1, $2, $3, 'Camila Ferreira', 'camila.e2e@example.test', '(48) 99876-5432',
       'pickup', 'pay_at_store', 'PENDING_CONFIRMATION', 'not_entered',
       $4, 0, 0, $4, 0, $5, 'e2e-hash'
     )
     RETURNING id`,
    [orderNumber, publicId, unitId, totalCents, `e2e-${randomUUID()}`],
  );
  const orderId = orderRes.rows[0]!.id;

  await pool.query(
    `INSERT INTO "order_item" (
       "order_id", "product_id", "name_snapshot", "ean_snapshot",
       "unit_price_cents", "original_quantity", "quantity", "line_total_cents"
     )
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
    [orderId, productId, productName, ean, unitPriceCents, qty, totalCents],
  );

  await pool.query(
    `INSERT INTO "order_status_history" ("order_id", "from_status", "to_status", "actor_type")
     VALUES ($1, NULL, 'PENDING_CONFIRMATION', 'customer')`,
    [orderId],
  );

  return { orderId, orderNumber };
}

test.describe("F3a-04: admin orders panel E2E (AC-1 full flow & AC-8 mobile 390x844 + axe)", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !hasDatabase,
    "DATABASE_URL, DATABASE_MIGRATOR_URL, and AUTH_STAFF_SECRET must be set",
  );

  let pool: Pool;
  const runId = randomUUID().slice(0, 8);
  const catSlug = `e2e-f3a04-cat-${runId}`;
  const prodSlug = `e2e-f3a04-prod-${runId}`;
  const prodName = `Hidratante Corporal F3a-04 ${runId}`;
  const prodEan = "7891122334455";
  let km60UnitId = "";
  let productId = "";

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });

    const km60Res = await pool.query<{ id: string }>(
      `SELECT id FROM "unit" WHERE "slug" = 'km60' LIMIT 1`,
    );
    km60UnitId = km60Res.rows[0]!.id;

    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "category" ("slug", "name", "sellable", "published")
       VALUES ($1, 'Cosméticos F3a-04', true, true)
       RETURNING id`,
      [catSlug],
    );
    const catId = catRes.rows[0]!.id;

    const prodRes = await pool.query<{ id: string }>(
      `INSERT INTO "product" ("slug", "name", "description", "category_id", "ean", "price_cents", "max_per_cart", "status", "published_once")
       VALUES ($1, $2, 'Hidratante corporal 200ml', $3, $4, 3500, 10, 'published', true)
       RETURNING id`,
      [prodSlug, prodName, catId, prodEan],
    );
    productId = prodRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "stock_level" ("unit_id", "product_id", "on_hand", "version")
       VALUES ($1, $2, 10, 1)
       ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 10`,
      [km60UnitId, productId],
    );
  });

  test.afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  test("F3a-04 AC-1: create order -> Novos -> confirm (reserves stock) -> preparing -> ready (commits stock) -> complete with payment", async ({
    page,
  }) => {
    await signInNewAdmin(page);

    const { orderId, orderNumber } = await seedPendingOrder(
      pool,
      km60UnitId,
      productId,
      prodName,
      prodEan,
      2,
      3500,
    );

    // Appears in /admin/pedidos (Novos tab) with first name only (no email/phone)
    await page.goto("/admin/pedidos");
    await expect(page.getByRole("heading", { name: "Pedidos" })).toBeVisible();
    const orderCard = page.getByRole("link", { name: new RegExp(orderNumber) });
    await expect(orderCard).toBeVisible();
    await expect(orderCard).toContainText("Camila");
    await expect(orderCard).not.toContainText("camila.e2e@example.test");
    await expect(orderCard).not.toContainText("99876");

    // Open order detail
    await orderCard.click();
    await expect(page).toHaveURL(new RegExp(`/admin/pedidos/${orderNumber}$`));
    await expect(
      page.getByRole("heading", { name: `Pedido ${orderNumber}` }),
    ).toBeVisible();

    // Confirm order -> reserves stock
    await page.getByRole("button", { name: "Confirmar", exact: true }).click();
    await page
      .getByRole("button", { name: "Confirmar e reservar estoque" })
      .click();
    await expect(
      page.getByText("Confirmado (pagamento na retirada)").first(),
    ).toBeVisible();

    const activeRes = await pool.query<{ qty: number }>(
      `SELECT qty FROM "stock_reservation" WHERE "reference_id" = $1 AND "status" = 'active'`,
      [orderId],
    );
    expect(activeRes.rows[0]?.qty).toBe(2);

    // Start preparing
    await page.getByRole("button", { name: "Iniciar separação" }).click();
    await expect(page.getByText("Em separação").first()).toBeVisible();

    // Check printable picking list (AC-9)
    await page.goto(`/admin/pedidos/${orderNumber}/separacao`);
    await expect(page.getByText(prodName)).toBeVisible();
    await expect(page.getByText(prodEan)).toBeVisible();

    // Return to detail & mark ready -> commits stock (10 -> 8)
    await page.goto(`/admin/pedidos/${orderNumber}`);
    await page.getByRole("button", { name: "Pronto", exact: true }).click();
    await page
      .getByRole("button", { name: "Confirmar pronto e baixar" })
      .click();
    await expect(page.getByText("Pronto para retirada").first()).toBeVisible();

    const stockAfter = await pool.query<{ on_hand: number }>(
      `SELECT on_hand FROM "stock_level" WHERE "unit_id" = $1 AND "product_id" = $2`,
      [km60UnitId, productId],
    );
    expect(stockAfter.rows[0]?.on_hand).toBe(8);

    // Complete order with in-store payment
    await page.getByRole("button", { name: "Concluir", exact: true }).click();
    await page.getByLabel("Forma de pagamento recebida").selectOption("pix");
    await page.getByRole("button", { name: "Concluir pedido" }).click();
    await expect(page.getByText("Concluído").first()).toBeVisible();
  });

  test("F3a-04 AC-8: mobile (390x844) covers queue and confirmation with zero serious/critical axe violations", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInNewAdmin(page);

    const { orderNumber } = await seedPendingOrder(
      pool,
      km60UnitId,
      productId,
      prodName,
      prodEan,
      1,
      3500,
    );

    await page.goto("/admin/pedidos");
    await expect(
      page.getByRole("link", { name: new RegExp(orderNumber) }),
    ).toBeVisible();

    const queueAxe = await new AxeBuilder({ page }).analyze();
    expect(
      queueAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    await page.getByRole("link", { name: new RegExp(orderNumber) }).click();
    await expect(
      page.getByRole("heading", { name: `Pedido ${orderNumber}` }),
    ).toBeVisible();

    const detailAxe = await new AxeBuilder({ page }).analyze();
    expect(
      detailAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    await page.getByRole("button", { name: "Confirmar", exact: true }).click();
    await page
      .getByRole("button", { name: "Confirmar e reservar estoque" })
      .click();
    await expect(
      page.getByText("Confirmado (pagamento na retirada)").first(),
    ).toBeVisible();
  });
});
