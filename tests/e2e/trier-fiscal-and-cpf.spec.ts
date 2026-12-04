import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import * as OTPAuth from "otpauth";
import { Pool } from "pg";

const hasDatabase = Boolean(
  process.env.DATABASE_URL &&
    process.env.DATABASE_MIGRATOR_URL &&
    process.env.AUTH_STAFF_SECRET &&
    process.env.ORDER_ACCESS_COOKIE_SECRET &&
    process.env.FIELD_ENCRYPTION_KEY,
);

function makeSyntheticCpf(base9: string): string {
  let s1 = 0;
  for (let i = 0; i < 9; i++) {
    s1 += Number(base9[i]) * (10 - i);
  }
  const r1 = (s1 * 10) % 11;
  const d1 = r1 === 10 ? 0 : r1;

  let s2 = 0;
  for (let i = 0; i < 9; i++) {
    s2 += Number(base9[i]) * (11 - i);
  }
  s2 += d1 * 2;
  const r2 = (s2 * 10) % 11;
  const d2 = r2 === 10 ? 0 : r2;
  return `${base9}${d1}${d2}`;
}

function formatCpf(digits: string): string {
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

function makeSyntheticNfeKey(first43: string): string {
  let sum = 0;
  let weight = 2;
  for (let i = 42; i >= 0; i--) {
    sum += Number(first43[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rem = sum % 11;
  const dv = rem === 0 || rem === 1 ? 0 : 11 - rem;
  return `${first43}${dv}`;
}

async function signInNewAdmin(page: Page) {
  const suffix = randomUUID().slice(0, 8);
  const email = `e2e-f3a05-admin-${suffix}@example.test`;
  const password = `TrierAdmin!${suffix}99`;
  const name = `Admin Fiscal ${suffix}`;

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

test.describe("F3a-05: checkout CPF & admin Trier fiscal panel E2E (390x844 + axe)", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !hasDatabase,
    "DATABASE_URL, DATABASE_MIGRATOR_URL, AUTH_STAFF_SECRET, ORDER_ACCESS_COOKIE_SECRET, and FIELD_ENCRYPTION_KEY must be set",
  );

  let pool: Pool;
  const runId = randomUUID().slice(0, 8);
  const catSlug = `e2e-f3a05-cat-${runId}`;
  const prodSlug = `e2e-f3a05-prod-${runId}`;
  let unitId = "";
  let productId = "";
  let createdOrderNumberWithCpf = "";

  const syntheticCpfDigits = makeSyntheticCpf("412893756");
  const syntheticCpfFormatted = formatCpf(syntheticCpfDigits);

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });
    await pool.query(`DELETE FROM "rate_limit" WHERE key LIKE 'checkout_ip:%'`);

    const unitRes = await pool.query<{ id: string }>(
      `SELECT id FROM "unit" WHERE slug = 'km60' LIMIT 1`,
    );
    unitId = unitRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "unit_profile" ("unit_id", "address_line", "neighborhood", "city", "state", "cep", "phone", "whatsapp")
       VALUES ($1, 'Rod. Norberto Brunato, 123', 'KM 60', 'Tubarão', 'SC', '88708-000', '(48) 3622-0001', '5548999990001')
       ON CONFLICT ("unit_id") DO NOTHING`,
      [unitId],
    );

    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'true'::jsonb`,
    );
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'true'::jsonb`,
      [unitId],
    );
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES ('unit.temporarilyClosed', 'unit', $1, 'false'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'false'::jsonb`,
      [unitId],
    );

    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "category" ("name", "slug", "sellable", "requires_review", "published")
       VALUES ($1, $2, true, false, true)
       RETURNING id`,
      [`Perfumaria E2E F3a05 ${runId}`, catSlug],
    );
    const categoryId = catRes.rows[0]!.id;

    const uniqueTrierCode = Math.floor(500000 + Math.random() * 400000);
    const prodRes = await pool.query<{ id: string }>(
      `INSERT INTO "product" (
         "name", "slug", "description", "category_id", "price_cents",
         "ean", "trier_code", "status", "max_per_cart"
       )
       VALUES (
         $1, $2,
         'Creme hidratante facial dermatologicamente testado para uso diário E2E F3a-05.',
         $3, 3990, $4, $5, 'published', 10
       )
       RETURNING id`,
      [
        `Hidratante E2E F3a05 ${runId}`,
        prodSlug,
        categoryId,
        `789000${uniqueTrierCode}1`,
        uniqueTrierCode,
      ],
    );
    productId = prodRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "product_image" (
         "product_id", "storage_key", "width", "height", "alt", "sort", "is_primary"
       )
       VALUES ($1, $2, 800, 800, 'Hidratante', 0, true)`,
      [productId, `products/${productId}/e2e.webp`],
    );

    await pool.query(
      `INSERT INTO "stock_level" ("unit_id", "product_id", "on_hand", "version")
       VALUES ($1, $2, 20, 1)
       ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 20`,
      [unitId, productId],
    );
  });

  test.afterAll(async () => {
    await pool?.end();
  });

  test("AC-9 & AC-2: checkout works without CPF, rejects invalid CPF, and accepts valid CPF with consent without leaking to public page", async ({
    page,
  }) => {
    // Seed cart in localStorage
    await page.goto("/checkout");
    await page.evaluate(
      ({ pid }) => {
        window.localStorage.setItem(
          "sl_cart_v1",
          JSON.stringify({ unitSlug: "km60", items: [{ productId: pid, qty: 1 }] }),
        );
      },
      { pid: productId },
    );
    await page.reload();

    // 1. Checkout WITHOUT CPF
    await page.getByLabel(/Nome completo/).fill("Cliente Sem CPF");
    await page
      .getByLabel(/E-mail/)
      .fill(`semcpf-${runId}@example.test`);
    await page.getByLabel(/Telefone/).fill("(48) 99999-1001");
    await page.getByLabel(/Li e aceito os/).check();
    await page
      .getByRole("button", { name: "Enviar pedido para confirmação" })
      .click();
    await expect(page).toHaveURL(/\/pedido\/[A-Za-z0-9_-]+$/);

    // 2. Checkout WITH invalid CPF -> clear error; then valid CPF + consent -> succeeds
    await page.goto("/checkout");
    await page.evaluate(
      ({ pid }) => {
        window.localStorage.setItem(
          "sl_cart_v1",
          JSON.stringify({ unitSlug: "km60", items: [{ productId: pid, qty: 2 }] }),
        );
      },
      { pid: productId },
    );
    await page.reload();

    await page.getByLabel(/Nome completo/).fill("Cliente Com CPF");
    await page
      .getByLabel(/E-mail/)
      .fill(`comcpf-${runId}@example.test`);
    await page.getByLabel(/Telefone/).fill("(48) 99999-1002");
    await page.getByLabel(/CPF na nota fiscal/).fill("111.111.111-11");
    await page.getByLabel(/Autorizo o uso do meu CPF/).check();
    await page.getByLabel(/Li e aceito os/).check();
    await page
      .getByRole("button", { name: "Enviar pedido para confirmação" })
      .click();

    await expect(page.getByRole("alert").first()).toContainText(/CPF inválido/i);

    // Fix CPF to synthetically valid CPF
    await page.getByLabel(/CPF na nota fiscal/).fill(syntheticCpfFormatted);
    await page
      .getByRole("button", { name: "Enviar pedido para confirmação" })
      .click();

    await expect(page).toHaveURL(/\/pedido\/[A-Za-z0-9_-]+$/);

    // AC-2: Public order page MUST NOT contain the CPF
    const publicHtml = await page.content();
    expect(publicHtml).not.toContain(syntheticCpfDigits);
    expect(publicHtml).not.toContain(syntheticCpfFormatted);

    // Grab the created order number from DB for the admin E2E test
    const res = await pool.query<{ number: string }>(
      `SELECT number FROM "order" WHERE contact_email = $1 ORDER BY created_at DESC LIMIT 1`,
      [`comcpf-${runId}@example.test`],
    );
    createdOrderNumberWithCpf = res.rows[0]!.number;
    expect(createdOrderNumberWithCpf).toMatch(/^SL-\d{6,}$/);
  });

  test("AC-3, AC-4, AC-5: admin fiscal panel + CPF reveal at 390x844 with zero serious axe violations", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInNewAdmin(page);

    // Confirm the order first so it appears in "Pendente de lançamento"
    const detailResponse = await page.goto(
      `/admin/pedidos/${createdOrderNumberWithCpf}`,
    );
    expect(detailResponse?.headers()["cache-control"]).toContain("no-store");

    await page.getByRole("button", { name: "Confirmar", exact: true }).click();
    await page
      .getByRole("button", { name: "Confirmar e reservar estoque" })
      .click();
    await expect(
      page.getByText("Pedido confirmado e estoque reservado."),
    ).toBeVisible();

    // Verify order appears in "Pendente de lançamento" filter
    await page.goto("/admin/pedidos?fiscal=pendente");
    await expect(page.getByText(createdOrderNumberWithCpf)).toBeVisible();

    // Open order detail again
    await page.goto(`/admin/pedidos/${createdOrderNumberWithCpf}`);

    // CPF starts masked
    await expect(page.getByTestId("invoice-cpf-value")).toHaveText(
      "***.***.***-**",
    );

    // Click "Revelar CPF"
    await page.getByRole("button", { name: "Revelar CPF" }).click();
    await expect(page.getByTestId("invoice-cpf-value")).toHaveText(
      syntheticCpfFormatted,
    );

    // Hide CPF
    await page.getByRole("button", { name: "Ocultar" }).click();
    await expect(page.getByTestId("invoice-cpf-value")).toHaveText(
      "***.***.***-**",
    );

    // Advance fiscal track: not_entered -> entered
    await page.getByLabel(/Número da venda no Trier/).fill("VND-E2E-05");
    await page.getByRole("button", { name: "Marquei no Trier" }).click();
    await expect(
      page.getByText("Pedido marcado como lançado no Trier."),
    ).toBeVisible();

    // Try invalid NF-e key -> rejected
    const base43 = "4226120000000000019155001000000123100000123";
    const validKey = makeSyntheticNfeKey(base43);
    const invalidKey = `${base43}${(Number(validKey[43]) + 1) % 10}`;

    await page.getByLabel(/Número da NF/).fill("NF-E2E-05");
    await page.getByLabel(/Chave de acesso da NF/).fill(invalidKey);
    await page.getByRole("button", { name: "NF emitida" }).click();
    await expect(page.getByText(/Chave de acesso da NF inválida/i)).toBeVisible();

    // Submit valid NF-e key -> invoiced
    await page.getByLabel(/Chave de acesso da NF/).fill(validKey);
    await page.getByRole("button", { name: "NF emitida" }).click();
    await expect(
      page.getByText("Nota fiscal registrada com sucesso."),
    ).toBeVisible();

    // Run axe accessibility check at 390x844
    const axeResults = await new AxeBuilder({ page }).analyze();
    const serious = axeResults.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(serious).toEqual([]);
  });
});
