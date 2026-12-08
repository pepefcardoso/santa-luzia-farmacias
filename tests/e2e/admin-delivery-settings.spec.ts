import { createHash, randomBytes, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import * as OTPAuth from "otpauth";
import { Pool } from "pg";

const hasDatabase = Boolean(
  process.env.DATABASE_URL &&
    process.env.DATABASE_MIGRATOR_URL &&
    process.env.AUTH_STAFF_SECRET,
);

async function onboardStaffWithRole(
  page: Page,
  pool: Pool,
  role: "manager" | "attendant",
  unitSlug: "km60" | "morrotes",
) {
  const unitRes = await pool.query<{ id: string }>(
    `SELECT id FROM "unit" WHERE slug = $1 LIMIT 1`,
    [unitSlug],
  );
  const unitId = unitRes.rows[0]!.id;

  const suffix = randomUUID().slice(0, 8);
  const email = `e2e-deliv-${role}-${suffix}@example.test`;
  const password = `DelivStaff!${suffix}99`;
  const name = `Staff ${role} ${suffix}`;
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await pool.query(
    `INSERT INTO "staff_invitation" ("email", "role", "unit_ids", "token_hash", "expires_at")
     VALUES ($1, $2, $3::uuid[], $4, $5)`,
    [email, role, [unitId], tokenHash, expiresAt],
  );

  await page.goto(`/admin/convite/${rawToken}`);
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

  return { unitId };
}

test.describe("F3d-01: /admin/configuracoes Entrega block (390x844 + axe + RBAC)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("F3d-01 AC-1, AC-5, AC-6: manager configures fee bands and slot rules with accessible validation, persistence, and zero serious/critical axe violations", async ({
    page,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL, DATABASE_MIGRATOR_URL, and AUTH_STAFF_SECRET must be set",
    );

    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });
    try {
      const { unitId } = await onboardStaffWithRole(page, pool, "manager", "km60");

      // Clean any previous delivery config for km60
      await pool.query(`DELETE FROM "delivery_fee_band" WHERE unit_id = $1`, [unitId]);
      await pool.query(`DELETE FROM "delivery_slot_rule" WHERE unit_id = $1`, [unitId]);
      await pool.query(
        `DELETE FROM "app_setting" WHERE key LIKE 'delivery.%' AND scope = 'unit' AND scope_id = $1`,
        [unitId],
      );

      await page.goto("/admin/configuracoes");
      await page.getByRole("button", { name: "Entrega" }).click();

      // Manager does NOT see admin-only IBGE section
      await expect(
        page.getByText(/Municípios atendidos \(somente administrador\)/i),
      ).toHaveCount(0);

      // Save unit delivery settings (maxDistanceM = 5000, minFeeCents = 500, freeAboveCents = 15000)
      await page
        .getByLabel(/Distância máxima em metros/i)
        .fill("5000");
      await page.getByLabel(/Frete mínimo em centavos/i).fill("500");
      await page.getByLabel(/Frete grátis a partir de/i).fill("15000");
      await page
        .getByRole("button", { name: /Salvar configurações de entrega/i })
        .click();
      await expect(
        page.getByText("Configurações de entrega salvas com sucesso."),
      ).toBeVisible();

      // Validation error check: gap (last band 3000 < maxDistanceM 5000)
      await page.getByRole("button", { name: "Adicionar faixa" }).click();
      await page.getByLabel("Faixa 1: até (m)").fill("3000");
      await page.getByLabel("Faixa 1: valor (centavos)").fill("600");
      await page.getByRole("button", { name: "Salvar faixas de frete" }).click();

      const bandErrorAlert = page.locator("#delivery-bands-error [role='alert']");
      await expect(bandErrorAlert).toBeVisible();
      await expect(bandErrorAlert).toContainText(/Lacuna na cobertura/i);
      await expect(page.getByLabel("Faixa 1: até (m)")).toHaveAttribute(
        "aria-invalid",
        "true",
      );

      // Add second band covering 5000 m -> saves cleanly
      await page.getByRole("button", { name: "Adicionar faixa" }).click();
      await page.getByLabel("Faixa 2: até (m)").fill("5000");
      await page.getByLabel("Faixa 2: valor (centavos)").fill("1000");
      await page.getByRole("button", { name: "Salvar faixas de frete" }).click();
      await expect(
        page.getByText("Faixas de frete salvas com sucesso."),
      ).toBeVisible();

      // Add a slot rule on Monday 08:00-12:00 and one on Sunday (outside KM 60 hours -> warning)
      await page.getByRole("button", { name: "Adicionar janela" }).click();
      await page.getByLabel("Janela 1: dia").selectOption("0"); // Domingo
      await page.getByRole("button", { name: "Salvar regras de janela" }).click();
      await expect(
        page.getByText("Regras de janela salvas com sucesso."),
      ).toBeVisible();
      await expect(
        page.getByText(/Atenção — janelas fora do horário da unidade/i),
      ).toBeVisible();

      // Reload and verify persistence
      await page.reload();
      await page.getByRole("button", { name: "Entrega" }).click();
      await expect(page.getByLabel("Faixa 1: até (m)")).toHaveValue("3000");
      await expect(page.getByLabel("Faixa 2: até (m)")).toHaveValue("5000");
      await expect(page.getByLabel("Janela 1: dia")).toHaveValue("0");

      // Axe accessibility check at 390x844
      const axeResults = await new AxeBuilder({ page }).analyze();
      expect(
        axeResults.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);
    } finally {
      await pool.end();
    }
  });

  test("F3d-01 AC-5: attendant cannot access /admin/configuracoes or the Entrega block", async ({
    page,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL, DATABASE_MIGRATOR_URL, and AUTH_STAFF_SECRET must be set",
    );

    const pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });
    try {
      await onboardStaffWithRole(page, pool, "attendant", "km60");

      await page.goto("/admin/configuracoes");
      await expect(page).toHaveURL(/\/admin$/);
      await expect(page.getByRole("button", { name: "Entrega" })).toHaveCount(0);
    } finally {
      await pool.end();
    }
  });
});
