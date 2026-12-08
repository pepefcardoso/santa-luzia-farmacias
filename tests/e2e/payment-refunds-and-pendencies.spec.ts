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
  const email = `e2e-refunds-admin-${suffix}@example.test`;
  const password = `RefundsAdmin!${suffix}99`;
  const name = `Admin Reembolsos ${suffix}`;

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

async function seedPaidOnlineOrder(pool: Pool, totalCents: number) {
  const unitRes = await pool.query<{ id: string }>(
    `SELECT id FROM "unit" ORDER BY created_at ASC LIMIT 1`,
  );
  const unitId = unitRes.rows[0]!.id;

  const seqRes = await pool.query<{ seq: string }>(
    `SELECT nextval('public.order_number_seq')::text AS seq`,
  );
  const orderNumber = `SL-${String(seqRes.rows[0]!.seq).padStart(6, "0")}`;
  const publicId = randomBytes(16).toString("base64url");

  const orderRes = await pool.query<{ id: string }>(
    `INSERT INTO "order" (
       "number", "public_id", "unit_id", "contact_name", "contact_email", "contact_phone",
       "fulfillment_type", "payment_mode", "status", "fiscal_status",
       "subtotal_cents", "discount_cents", "shipping_cents", "total_cents", "refunded_cents",
       "paid_at", "idempotency_key", "request_hash"
     )
     VALUES (
       $1, $2, $3, 'Cliente Sigiloso E2E', 'sigiloso.e2e@example.test', '(48) 99123-4567',
       'pickup', 'online', 'PAID', 'not_entered',
       $4, 0, 0, $4, 0, now(), $5, 'e2e-refund-hash'
     )
     RETURNING id`,
    [orderNumber, publicId, unitId, totalCents, `e2e-ref-${randomUUID()}`],
  );
  const orderId = orderRes.rows[0]!.id;

  const payRes = await pool.query<{ id: string }>(
    `INSERT INTO "payment" (
       "order_id", "provider", "method", "status", "amount_cents",
       "provider_ref", "idempotency_key", "paid_at"
     )
     VALUES ($1, 'fake', 'pix', 'PAID', $2, $3, $4, now())
     RETURNING id`,
    [
      orderId,
      totalCents,
      `fake_e2e_${randomUUID().slice(0, 8)}`,
      `order:${orderId}:pix:1`,
    ],
  );

  return { orderId, orderNumber, unitId, paymentId: payRes.rows[0]!.id };
}

test.describe("F3b-05: Admin refunds panel & /admin/pagamentos/pendencias (390x844, axe)", () => {
  test.skip(!hasDatabase, "Requires DATABASE_URL and AUTH_STAFF_SECRET");

  test("F3b-05 AC-3 & AC-8: partial + remaining refund modal, retry failed refund, and pendencies page pass mobile 390x844 axe", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });

    try {
      await signInNewAdmin(page);

      // 1. Seed a paid R$ 50,00 online order for partial + remaining refund flow
      const ord1 = await seedPaidOnlineOrder(pool, 5_000);

      await page.goto(`/admin/pedidos/${ord1.orderNumber}`);
      await expect(
        page.getByRole("heading", { name: "Pagamento e reembolsos" }),
      ).toBeVisible();

      // Axe check on order detail with payment panel at 390x844
      const orderAxe = await new AxeBuilder({ page }).analyze();
      expect(
        orderAxe.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // Request partial refund of R$ 15,00
      await page.getByRole("button", { name: "Reembolsar" }).click();
      await page.getByLabel("Valor do reembolso (R$)").fill("15,00");
      await page
        .getByLabel("Motivo do reembolso")
        .fill("Reembolso parcial E2E");
      await page.getByRole("button", { name: "Confirmar reembolso" }).click();

      await expect(page.getByText(/Reembolso parcial E2E/)).toBeVisible();

      // Request remaining R$ 35,00 (pre-filled with remaining refundable balance)
      await page.getByRole("button", { name: "Reembolsar" }).click();
      await expect(page.getByLabel("Valor do reembolso (R$)")).toHaveValue(
        "35,00",
      );
      await page
        .getByLabel("Motivo do reembolso")
        .fill("Reembolso restante E2E");
      await page.getByRole("button", { name: "Confirmar reembolso" }).click();

      await expect(page.getByText(/Reembolso restante E2E/)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Reembolsar" }),
      ).toHaveCount(0);

      // 2. Seed a failed refund + needs_review payment on a second order
      const ord2 = await seedPaidOnlineOrder(pool, 3_000);
      await pool.query(
        `UPDATE "payment" SET needs_review = true, review_reason = 'amount_mismatch' WHERE id = $1`,
        [ord2.paymentId],
      );
      await pool.query(
        `INSERT INTO "refund" (
           "payment_id", "order_id", "amount_cents", "status",
           "failure_code", "attempts", "reason", "requested_by"
         )
         VALUES ($1, $2, 3000, 'failed', 'GATEWAY_TIMEOUT', 5, 'Falha simulada E2E', 'system:payments')`,
        [ord2.paymentId, ord2.orderId],
      );

      await page.goto("/admin/pagamentos/pendencias");
      await expect(
        page.getByRole("heading", {
          name: "Pendências de pagamento e reembolso",
        }),
      ).toBeVisible();
      const failedRow = page
        .getByRole("row", { name: new RegExp(ord2.orderNumber) })
        .first();
      await expect(failedRow.getByText("GATEWAY_TIMEOUT")).toBeVisible();
      await expect(
        page
          .getByRole("row", { name: new RegExp(`${ord2.orderNumber}.*amount_mismatch`) })
          .first(),
      ).toBeVisible();

      // Zero customer PII on pendencies page
      const bodyText = await page.locator("body").innerText();
      expect(bodyText).not.toContain("sigiloso.e2e@example.test");
      expect(bodyText).not.toContain("99123-4567");
      expect(bodyText).not.toContain("Cliente Sigiloso E2E");

      // Axe check on /admin/pagamentos/pendencias at 390x844
      const pendenciesAxe = await new AxeBuilder({ page }).analyze();
      expect(
        pendenciesAxe.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        ),
      ).toEqual([]);

      // Click "Tentar novamente" on the failed refund for ord2
      await failedRow
        .getByRole("button", { name: "Tentar novamente" })
        .click();
      await expect(
        page.getByText(/Nova tentativa de reembolso enfileirada/),
      ).toBeVisible();
    } finally {
      await pool.end();
    }
  });
});
