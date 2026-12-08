import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import * as OTPAuth from "otpauth";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.AUTH_STAFF_SECRET,
);

const LIFECYCLE_JOBS = [
  "orders.expire_pending",
  "orders.expire_reservations",
  "orders.sla_alerts",
  "orders.pickup_hold",
  "privacy.purge_cpf",
  "maintenance.cleanup",
] as const;

test.describe("F3a-06: /admin/sistema/jobs lifecycle overview & axe a11y", () => {
  test("F3a-06: admin views all lifecycle jobs on /admin/sistema/jobs with zero serious/critical axe violations", async ({
    page,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and AUTH_STAFF_SECRET must be set for admin jobs E2E",
    );

    const suffix = randomUUID().slice(0, 8);
    const email = `e2e-jobs-admin-${suffix}@example.test`;
    const password = `JobsAdmin!${suffix}99`;
    const name = `Admin Jobs ${suffix}`;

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

    await page.goto("/admin/sistema/jobs");
    await expect(
      page.getByRole("heading", { name: "Fila de jobs do sistema" }),
    ).toBeVisible();

    for (const jobName of LIFECYCLE_JOBS) {
      await expect(page.getByText(jobName, { exact: true })).toBeVisible();
    }

    const axeResults = await new AxeBuilder({ page }).analyze();
    expect(
      axeResults.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);
  });
});
