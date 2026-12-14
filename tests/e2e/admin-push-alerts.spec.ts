import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import * as OTPAuth from "otpauth";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.AUTH_STAFF_SECRET,
);

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to bind ephemeral port")));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 404 || res.status === 307) {
        return;
      }
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server at ${url} did not become ready within ${timeoutMs}ms`);
}

async function onboardStaffAndLogin(page: Page, baseOrigin: string) {
  const suffix = randomUUID().slice(0, 8);
  const email = `e2e-push-admin-${suffix}@example.test`;
  const password = `PushAdmin!${suffix}99`;
  const name = `Admin Push ${suffix}`;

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
  await page.goto(`${baseOrigin}${inviteUrl.pathname}${inviteUrl.search}`);
  await page.getByLabel("Nome completo").fill(name);
  await page.getByLabel("Senha (mínimo de 12 caracteres)").fill(password);
  await page.getByRole("button", { name: "Aceitar convite e continuar" }).click();

  await expect(page).toHaveURL(/\/admin\/2fa\/setup$/);
  await page
    .getByLabel("Confirme sua senha para gerar a chave 2FA")
    .fill(password);
  await page.getByRole("button", { name: "Gerar chave do autenticador" }).click();

  const totpUri =
    (await page.getByTestId("totp-uri").textContent())?.trim() ?? "";
  const code = OTPAuth.URI.parse(totpUri).generate();
  await page
    .getByLabel("3. Digite o código de 6 dígitos do autenticador")
    .fill(code);
  await page.getByRole("button", { name: "Ativar 2FA e entrar" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

test.describe("F3a-08 Optional Staff Web Push Alerts (E2E)", () => {
  test("F3a-08: /sw.js and /manifest.webmanifest serve correctly with /admin/ scope", async ({
    request,
  }) => {
    const swRes = await request.get("/sw.js");
    expect(swRes.status()).toBe(200);
    const swBody = await swRes.text();
    expect(swBody).toContain('addEventListener("push"');
    expect(swBody).toContain('addEventListener("notificationclick"');
    expect(swBody).not.toContain('addEventListener("fetch"');

    const manifestRes = await request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const manifestJson = (await manifestRes.json()) as Record<string, unknown>;
    expect(manifestJson.scope).toBe("/admin/");
    expect(manifestJson.start_url).toBe("/admin/pedidos");
    expect(manifestJson.display).toBe("standalone");
  });

  test("F3a-08 AC-4: /admin/conta hides push alerts section when VAPID is absent (390x844, axe clean)", async ({
    page,
    baseURL,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and AUTH_STAFF_SECRET must be set for /admin/conta E2E",
    );
    test.skip(
      Boolean(
        process.env.VAPID_PUBLIC_KEY &&
          process.env.VAPID_PRIVATE_KEY &&
          process.env.VAPID_SUBJECT,
      ),
      "Default test server has VAPID configured",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await onboardStaffAndLogin(page, baseURL ?? "http://127.0.0.1:3000");

    await page.goto("/admin/conta");
    await expect(
      page.getByRole("heading", { name: "Minha conta" }),
    ).toBeVisible();
    await expect(page.getByTestId("push-alerts-section")).toHaveCount(0);

    const axe = await new AxeBuilder({ page }).analyze();
    expect(
      axe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);
  });

  test("F3a-08: /admin/conta shows push alerts section with iOS instructions when VAPID is present (390x844, axe clean)", async ({
    page,
  }) => {
    test.skip(
      !hasDatabase,
      "DATABASE_URL and AUTH_STAFF_SECRET must be set for /admin/conta VAPID E2E",
    );

    const port = await getFreePort();
    const origin = `http://127.0.0.1:${port}`;
    const child: ChildProcess = spawn(
      process.execPath,
      [
        "./node_modules/next/dist/bin/next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        String(port),
      ],
      {
        env: {
          ...process.env,
          NEXT_PUBLIC_APP_URL: origin,
          FAKE_PAYMENT_ALLOW_LOCAL_E2E: "true",
          WORKER_ENABLED: "false",
          VAPID_PUBLIC_KEY: randomBytes(65).toString("base64url"),
          VAPID_PRIVATE_KEY: randomBytes(32).toString("base64url"),
          VAPID_SUBJECT: "mailto:contato@exemplo.test",
        },
        stdio: "ignore",
      },
    );

    try {
      await waitForServer(`${origin}/api/health`);

      await page.setViewportSize({ width: 390, height: 844 });
      await onboardStaffAndLogin(page, origin);

      await page.goto(`${origin}/admin/conta`);
      await expect(
        page.getByRole("heading", { name: "Minha conta" }),
      ).toBeVisible();

      const pushSection = page.getByTestId("push-alerts-section");
      await expect(pushSection).toBeVisible();
      await expect(
        pushSection.getByRole("heading", {
          name: "Alertas push de novos pedidos",
        }),
      ).toBeVisible();
      await expect(pushSection).toContainText("Adicionar à Tela de Início");
      await expect(
        pushSection.getByRole("button", { name: "Ativar alertas push" }),
      ).toBeVisible();

      const axe = await new AxeBuilder({ page }).analyze();
      expect(
        axe.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);
    } finally {
      child.kill("SIGTERM");
    }
  });
});
