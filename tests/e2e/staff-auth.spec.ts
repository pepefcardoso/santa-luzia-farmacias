import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import * as OTPAuth from "otpauth";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.AUTH_STAFF_SECRET,
);

test.describe("F1-04: staff admin onboarding and mandatory 2FA", () => {
  test("F1-04 AC-1: create-admin -> accept invite -> /admin blocked until 2FA -> configure TOTP -> admin panel -> re-login with TOTP", async ({
    page,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and AUTH_STAFF_SECRET must be set for staff E2E",
    );

    const suffix = randomUUID().slice(0, 8);
    const email = `e2e-admin-${suffix}@example.test`;
    const password = `AdminE2E!${suffix}99`;
    const name = `Admin E2E ${suffix}`;

    // 1. Run create-admin CLI (--force in case another E2E run left an admin)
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
      {
        encoding: "utf8",
        env: process.env,
      },
    ).trim();

    const inviteUrl = new URL(stdout.split(/\r?\n/).pop() ?? "");
    expect(inviteUrl.pathname).toMatch(/^\/admin\/convite\//);

    // 2. Accept invitation
    await page.goto(`${inviteUrl.pathname}${inviteUrl.search}`);
    await page.getByLabel("Nome completo").fill(name);
    await page.getByLabel("Senha (mínimo de 12 caracteres)").fill(password);
    await page
      .getByRole("button", { name: "Aceitar convite e continuar" })
      .click();

    await expect(page).toHaveURL(/\/admin\/2fa\/setup$/);

    // 3. Before 2FA is active, navigating to /admin redirects back to /admin/2fa/setup
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/2fa\/setup$/);

    // 4. Configure TOTP
    await page
      .getByLabel("Confirme sua senha para gerar a chave 2FA")
      .fill(password);
    await page
      .getByRole("button", { name: "Gerar chave do autenticador" })
      .click();

    const totpUriEl = page.getByTestId("totp-uri");
    await expect(totpUriEl).toBeVisible();
    const totpUri = (await totpUriEl.textContent())?.trim() ?? "";
    expect(totpUri).toContain("otpauth://totp/");

    const backupItems = page.locator('[data-testid="backup-codes-list"] li');
    await expect(backupItems).toHaveCount(8);

    const totp = OTPAuth.URI.parse(totpUri);
    const code = totp.generate();

    await page
      .getByLabel("3. Digite o código de 6 dígitos do autenticador")
      .fill(code);
    await page.getByRole("button", { name: "Ativar 2FA e entrar" }).click();

    // 5. Admin panel accessible after 2FA
    await expect(page).toHaveURL(/\/admin$/);
    await expect(
      page.getByRole("heading", { name: `Olá, ${name}` }),
    ).toBeVisible();

    // 6. Sign out and verify /admin redirects to /admin/login
    await page.getByRole("button", { name: "Sair" }).click();
    await expect(page).toHaveURL(/\/admin\/login/);

    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin$/);
  });
});
