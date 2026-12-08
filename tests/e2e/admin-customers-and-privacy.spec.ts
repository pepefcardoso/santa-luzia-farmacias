import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import * as OTPAuth from "otpauth";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.AUTH_STAFF_SECRET,
);
const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:8025";

async function waitForMailpitMessage(
  request: import("@playwright/test").APIRequestContext,
  recipientEmail: string,
  subjectFragment: string,
  timeoutMs = 15_000,
): Promise<{ ID: string; Text: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await request.get(`${MAILPIT_URL}/api/v1/messages?limit=20`);
    if (res.ok()) {
      const payload = (await res.json()) as {
        messages?: Array<{
          ID: string;
          Subject: string;
          To?: Array<{ Address: string }>;
        }>;
      };
      const match = payload.messages?.find(
        (m) =>
          m.Subject.toLowerCase().includes(subjectFragment.toLowerCase()) &&
          m.To?.some(
            (t) => t.Address.toLowerCase() === recipientEmail.toLowerCase(),
          ),
      );
      if (match) {
        const detailRes = await request.get(
          `${MAILPIT_URL}/api/v1/message/${match.ID}`,
        );
        if (detailRes.ok()) {
          const detail = (await detailRes.json()) as { Text?: string };
          return { ID: match.ID, Text: detail.Text ?? "" };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(
    `Timed out waiting for Mailpit message to ${recipientEmail} matching "${subjectFragment}"`,
  );
}

test.describe("F3a-07: Public LGPD request, email confirmation, and admin processing (390x844 + axe)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("F3a-07 AC-2, AC-3 & a11y: public request -> single-use confirmation -> admin export processing in 390x844 with zero serious axe violations", async ({
    page,
    request,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and AUTH_STAFF_SECRET must be set for F3a-07 E2E",
    );

    const suffix = randomUUID().slice(0, 8);
    const subjectEmail = `e2e-lgpd-${suffix}@example.test`;

    // 1. Public LGPD request form (/privacidade/solicitacao)
    await page.goto("/privacidade/solicitacao");
    await expect(
      page.getByRole("heading", { name: "Direitos do Titular (LGPD)" }),
    ).toBeVisible();

    const publicAxe = await new AxeBuilder({ page }).analyze();
    expect(
      publicAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    await page
      .getByLabel("E-mail utilizado nas compras ou cadastro")
      .fill(subjectEmail);
    await page.getByLabel("Tipo de solicitação (LGPD)").selectOption("export");
    await page.getByRole("button", { name: "Enviar solicitação" }).click();

    await expect(
      page.getByText(/você receberá um e-mail com o link de confirmação/i),
    ).toBeVisible();

    // 2. Fetch confirmation email from Mailpit & confirm single-use link
    const mail = await waitForMailpitMessage(
      request,
      subjectEmail,
      "Confirme sua solicitação de privacidade",
    );
    const tokenMatch = mail.Text.match(
      /\/privacidade\/solicitacao\/confirmar\/([A-Za-z0-9_-]{43})/,
    );
    expect(tokenMatch?.[0]).toBeTruthy();

    await page.goto(tokenMatch![0]);
    await expect(
      page.getByRole("heading", { name: "Confirmar solicitação de privacidade" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Confirmar solicitação" }).click();
    await expect(
      page.getByText(/Solicitação confirmada com sucesso/i),
    ).toBeVisible();

    // Reusing the same confirmation link fails
    await page.goto(tokenMatch![0]);
    await page.getByRole("button", { name: "Confirmar solicitação" }).click();
    await expect(
      page.getByText(/Link de confirmação inválido ou expirado/i),
    ).toBeVisible();

    // 3. Create & authenticate admin staff user, then process request on /admin/privacidade
    const adminEmail = `e2e-priv-admin-${suffix}@example.test`;
    const adminPassword = `PrivAdmin!${suffix}99`;
    const adminName = `Admin Priv ${suffix}`;

    const stdout = execFileSync(
      process.execPath,
      [
        "./node_modules/tsx/dist/cli.mjs",
        "--conditions=react-server",
        "scripts/create-admin.ts",
        "--email",
        adminEmail,
        "--force",
      ],
      { encoding: "utf8", env: process.env },
    ).trim();

    const inviteUrl = new URL(stdout.split(/\r?\n/).pop() ?? "");
    await page.goto(`${inviteUrl.pathname}${inviteUrl.search}`);
    await page.getByLabel("Nome completo").fill(adminName);
    await page.getByLabel("Senha (mínimo de 12 caracteres)").fill(adminPassword);
    await page
      .getByRole("button", { name: "Aceitar convite e continuar" })
      .click();

    await expect(page).toHaveURL(/\/admin\/2fa\/setup$/);
    await page
      .getByLabel("Confirme sua senha para gerar a chave 2FA")
      .fill(adminPassword);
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

    // Visit /admin/clientes & check axe at 390x844
    await page.goto("/admin/clientes");
    await expect(
      page.getByRole("heading", { name: "Clientes" }),
    ).toBeVisible();
    const customersAxe = await new AxeBuilder({ page }).analyze();
    expect(
      customersAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    // Visit /admin/privacidade, check axe at 390x844, and generate export
    await page.goto("/admin/privacidade");
    await expect(
      page.getByRole("heading", { name: "Solicitações de Privacidade (LGPD)" }),
    ).toBeVisible();
    await expect(page.getByText(subjectEmail)).toBeVisible();

    const privacyAxe = await new AxeBuilder({ page }).analyze();
    expect(
      privacyAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Gerar exportação" }).first().click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^exportacao-lgpd-.*\.json$/);

    await expect(
      page.getByText(/Exportação gerada e baixada com sucesso/i),
    ).toBeVisible();
  });
});
