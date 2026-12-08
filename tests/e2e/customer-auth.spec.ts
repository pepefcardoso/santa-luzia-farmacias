import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const mailpitUrl = process.env.MAILPIT_URL;

interface MailpitMessageSummary {
  ID: string;
}

interface MailpitMessagesResponse {
  messages: MailpitMessageSummary[];
}

interface MailpitMessageDetail {
  Text: string;
  HTML: string;
}

async function waitForMailpitMessage(
  recipient: string,
  timeoutMs = 15_000,
): Promise<MailpitMessageDetail> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(
      `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(recipient)}`,
    );
    if (res.ok) {
      const data = (await res.json()) as MailpitMessagesResponse;
      if (data.messages.length > 0) {
        const detailRes = await fetch(
          `${mailpitUrl}/api/v1/message/${data.messages[0]!.ID}`,
        );
        if (detailRes.ok) {
          return (await detailRes.json()) as MailpitMessageDetail;
        }
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Mailpit email to ${recipient}`);
}

test.describe("F1-03: customer authentication flows", () => {
  test("F1-03 AC-5: /conta without session redirects to /conta/entrar?next=%2Fconta", async ({
    page,
  }) => {
    await page.goto("/conta");
    await expect(page).toHaveURL(/\/conta\/entrar\?next=%2Fconta$/);
    await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible();
  });

  test("F1-03 AC-1: sign up -> verify email via Mailpit -> sign in -> sign out", async ({
    page,
  }) => {
    test.skip(!mailpitUrl, "MAILPIT_URL is not configured");

    const suffix = randomUUID().slice(0, 8);
    const email = `e2e-customer-${suffix}@example.test`;
    const password = `SenhaE2E!${suffix}99`;
    const name = `Cliente E2E ${suffix}`;

    // 1. Cadastrar
    await page.goto("/conta/cadastrar");
    await page.getByLabel("Nome completo").fill(name);
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha (mínimo de 10 caracteres)").fill(password);
    await page.locator("#signup-accept-terms").check();
    await page.getByRole("button", { name: "Criar conta" }).click();

    await expect(page.getByRole("status")).toContainText(
      "link de confirmação",
    );

    // 2. Receber e-mail no Mailpit e extrair link de verificação
    const message = await waitForMailpitMessage(email);
    const linkMatch = message.Text.match(
      /https?:\/\/[^\s]+\/conta\/verificar-email\?token=[^\s]+/,
    );
    expect(linkMatch).not.toBeNull();
    const verifyUrl = new URL(linkMatch![0]);

    // 3. Verificar e-mail
    await page.goto(`${verifyUrl.pathname}${verifyUrl.search}`);
    await expect(page.getByRole("status")).toContainText(
      "E-mail confirmado com sucesso",
    );

    // 4. Entrar
    await page.getByRole("link", { name: "Ir para entrar" }).click();
    await expect(page).toHaveURL(/\/conta\/entrar/);
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha").fill(password);
    await page.getByRole("button", { name: "Entrar" }).click();

    await expect(page).toHaveURL(/\/conta$/);
    await expect(
      page.getByRole("heading", { name: `Olá, ${name}` }),
    ).toBeVisible();

    // 5. Sair
    await page.getByRole("button", { name: "Sair" }).click();
    await expect(page).toHaveURL(/\/conta\/entrar/);

    // Confirmar que /conta volta a redirecionar
    await page.goto("/conta");
    await expect(page).toHaveURL(/\/conta\/entrar\?next=%2Fconta$/);
  });
});
