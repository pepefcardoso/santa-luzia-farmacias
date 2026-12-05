import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import * as OTPAuth from "otpauth";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.AUTH_STAFF_SECRET,
);

test.describe("F3b-01: /admin/configuracoes Pagamentos block (390x844 + axe)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("F3b-01: admin manages Pagamentos settings in 390x844 with credential guard and zero serious/critical axe violations", async ({
    page,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and AUTH_STAFF_SECRET must be set for admin payments settings E2E",
    );

    const suffix = randomUUID().slice(0, 8);
    const email = `e2e-pay-admin-${suffix}@example.test`;
    const password = `PayAdmin!${suffix}99`;
    const name = `Admin Pagamentos ${suffix}`;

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

    await page.goto("/admin/configuracoes");
    await page.getByRole("button", { name: "Pagamentos" }).click();

    await expect(
      page.getByRole("heading", { name: "Status das credenciais de provedores" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Pagamentos online" }),
    ).toBeVisible();

    // Verify no secret values are rendered in the DOM
    const html = await page.content();
    expect(html).not.toContain("PAGBANK_API_TOKEN");
    expect(html).not.toContain("CIELO_MERCHANT_KEY");

    // Guard check: trying to enable Pix with unconfigured PagBank fails with clear PT-BR message
    await page.getByLabel(/Provedor Pix/i).selectOption("pagbank");
    await page.getByLabel(/Habilitar Pix online/i).check();
    await page
      .getByRole("button", { name: "Salvar configurações de pagamentos" })
      .click();
    await expect(
      page.getByText(/credenciais do provedor "pagbank" não estão configuradas/i),
    ).toBeVisible();

    // Uncheck Pix and update TTL to 25 minutes -> saves cleanly
    await page.getByLabel(/Habilitar Pix online/i).uncheck();
    await page.getByLabel(/Validade do Pix em minutos/i).fill("25");
    await page
      .getByRole("button", { name: "Salvar configurações de pagamentos" })
      .click();
    await expect(
      page.getByText("Configurações de pagamentos salvas com sucesso."),
    ).toBeVisible();

    const axeResults = await new AxeBuilder({ page }).analyze();
    expect(
      axeResults.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);
  });
});
