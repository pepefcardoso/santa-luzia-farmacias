import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import * as OTPAuth from "otpauth";
import { Pool } from "pg";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.AUTH_STAFF_SECRET,
);

test.describe("F1-07 AC-6 & AC-7: admin shell navigation, team invite, audit filter, CSP, and axe a11y", () => {
  test("F1-07 AC-6 & AC-7: desktop & mobile (390x844) admin shell flow passes CSP and axe-core", async ({
    page,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and AUTH_STAFF_SECRET must be set for admin shell E2E",
    );

    // Clear shared 127.0.0.1 invite rate-limit bucket accumulated by earlier E2E admin onboarding specs
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await pool.query(
        `DELETE FROM "rate_limit" WHERE "key" LIKE 'rl:staff:invite:%'`,
      );
    } finally {
      await pool.end();
    }

    await page.addInitScript(() => {
      window.addEventListener("securitypolicyviolation", (event) => {
        (window as unknown as { __cspViolations?: string[] }).__cspViolations =
          [
            ...((window as unknown as { __cspViolations?: string[] })
              .__cspViolations ?? []),
            `${event.violatedDirective}:${event.blockedURI}`,
          ];
      });
    });

    const suffix = randomUUID().slice(0, 8);
    const email = `e2e-shell-admin-${suffix}@example.test`;
    const password = `ShellAdmin!${suffix}99`;
    const name = `Admin Shell ${suffix}`;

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

    const assertNoCspViolations = async () => {
      const cspViolations = await page.evaluate(
        () =>
          (window as unknown as { __cspViolations?: string[] })
            .__cspViolations ?? [],
      );
      expect(cspViolations).toEqual([]);
    };

    // Check /admin CSP (before axe-core injects scripts) and a11y
    await assertNoCspViolations();
    const homeAxe = await new AxeBuilder({ page }).analyze();
    expect(
      homeAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    // Navigate to /admin/equipe and invite a staff member
    await page.goto("/admin/equipe");
    await expect(
      page.getByRole("heading", { name: "Gestão de equipe" }),
    ).toBeVisible();

    await assertNoCspViolations();
    const equipeAxe = await new AxeBuilder({ page }).analyze();
    expect(
      equipeAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    await page
      .getByLabel("E-mail corporativo")
      .fill(`convidado-${suffix}@example.test`);
    await page.getByRole("button", { name: "Enviar convite" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Convite criado com sucesso",
    );

    // Navigate to /admin/auditoria and filter
    await page.goto("/admin/auditoria");
    await expect(
      page.getByRole("heading", { name: "Auditoria" }),
    ).toBeVisible();

    await assertNoCspViolations();
    const auditAxe = await new AxeBuilder({ page }).analyze();
    expect(
      auditAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    await page.getByLabel("Ação", { exact: true }).fill("staff.invitation_created");
    await page.getByRole("button", { name: "Filtrar" }).click();
    await expect(page.getByText("staff.invitation_created").first()).toBeVisible();

    // Navigate to /admin/conta and check a11y
    await page.goto("/admin/conta");
    await expect(
      page.getByRole("heading", { name: "Minha conta" }),
    ).toBeVisible();

    // Zero CSP violations on /admin/conta (checked before axe-core runs)
    await assertNoCspViolations();

    const contaAxe = await new AxeBuilder({ page }).analyze();
    expect(
      contaAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);
  });
});
