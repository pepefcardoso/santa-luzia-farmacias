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
  const email = `e2e-deliv-admin-${suffix}@example.test`;
  const password = `DelivAdmin!${suffix}99`;
  const name = `Admin Entregas ${suffix}`;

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

test.describe("F3d-04 AC-7 & AC-8: mobile 390x844 delivery operations, printable sheet, and axe", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ viewport: { width: 390, height: 844 } });
  test.skip(
    !hasDatabase,
    "Requires DATABASE_URL, DATABASE_MIGRATOR_URL, and AUTH_STAFF_SECRET",
  );

  let pool: Pool;
  const runId = randomUUID().slice(0, 8);
  let km60UnitId = "";
  let seededProductId = "";
  let seededCategoryId = "";
  let seededOrderId = "";
  let seededOrderNumber = "";
  const secretProductName = `Creme Hidratante Segredo ${runId}`;
  const customerEmail = `cliente.entrega.${runId}@example.test`;

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_MIGRATOR_URL });

    const km60Res = await pool.query<{ id: string }>(
      `SELECT id FROM "unit" WHERE "slug" = 'km60' LIMIT 1`,
    );
    km60UnitId = km60Res.rows[0]!.id;

    // Seed category & product & stock (NEVER writes global app_setting)
    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "category" ("name", "slug", "sellable", "requires_review")
       VALUES ($1, $2, true, false) RETURNING id`,
      [`Cat Entregas ${runId}`, `cat-entregas-${runId}`],
    );
    seededCategoryId = catRes.rows[0]!.id;

    const prodRes = await pool.query<{ id: string }>(
      `INSERT INTO "product" ("name", "slug", "category_id", "ean", "published")
       VALUES ($1, $2, $3, $4, true) RETURNING id`,
      [
        secretProductName,
        `prod-entregas-${runId}`,
        seededCategoryId,
        `7899${Math.floor(100000000 + Math.random() * 899999999)}`,
      ],
    );
    seededProductId = prodRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "stock_balance" ("unit_id", "product_id", "on_hand", "reserved")
       VALUES ($1, $2, 10, 2)
       ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 10, "reserved" = 2`,
      [km60UnitId, seededProductId],
    );

    // Seed a PAID delivery order ready to prepare -> dispatch -> attempt failed -> complete
    const seqRes = await pool.query<{ seq: string }>(
      `SELECT nextval('public.order_number_seq')::text AS seq`,
    );
    seededOrderNumber = `SL-${String(seqRes.rows[0]!.seq).padStart(6, "0")}`;
    const publicId = randomBytes(16).toString("base64url");

    const now = new Date();
    const slotStart = new Date(now.getTime() + 4 * 60 * 60 * 1000);
    const slotEnd = new Date(slotStart.getTime() + 2 * 60 * 60 * 1000);
    const slotDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
    }).format(slotStart);

    const addressSnapshot = {
      v: 1,
      cep: "88701000",
      street: "Av. Marcolino Martins Cabral",
      number: "987",
      complement: "Sala 3",
      neighborhood: "Centro",
      city: "Tubarão",
      state: "SC",
      ibgeCode: "4218707",
      reference: "Ao lado da farmácia",
    };

    const orderRes = await pool.query<{ id: string }>(
      `INSERT INTO "order" (
         "number", "public_id", "unit_id", "contact_name", "contact_email", "contact_phone",
         "fulfillment_type", "payment_mode", "status", "fiscal_status",
         "subtotal_cents", "discount_cents", "shipping_cents", "total_cents", "refunded_cents",
         "customer_note", "delivery_address", "delivery_distance_m",
         "delivery_slot_start", "delivery_slot_end", "delivery_approx",
         "paid_at", "idempotency_key", "request_hash"
       )
       VALUES (
         $1, $2, $3, 'Beatriz Alves', $4, '(48) 99876-5432',
         'delivery', 'online', 'PREPARING', 'not_entered',
         5000, 0, 800, 5800, 0,
         'Ligar ao chegar', $5::jsonb, 2400,
         $6, $7, true,
         now(), $8, 'e2e-deliv-hash'
       )
       RETURNING id`,
      [
        seededOrderNumber,
        publicId,
        km60UnitId,
        customerEmail,
        JSON.stringify(addressSnapshot),
        slotStart.toISOString(),
        slotEnd.toISOString(),
        `e2e-deliv-${randomUUID()}`,
      ],
    );
    seededOrderId = orderRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "order_item" (
         "order_id", "product_id", "name_snapshot", "ean_snapshot",
         "unit_price_cents", "original_quantity", "quantity", "line_total_cents"
       )
       VALUES ($1, $2, $3, '7890000000001', 2500, 2, 2, 5000)`,
      [seededOrderId, seededProductId, secretProductName],
    );

    await pool.query(
      `INSERT INTO "stock_reservation" (
         "unit_id", "product_id", "reference_type", "reference_id",
         "quantity", "status", "expires_at"
       )
       VALUES ($1, $2, 'order', $3, 2, 'active', now() + interval '24 hours')`,
      [km60UnitId, seededProductId, seededOrderId],
    );

    await pool.query(
      `INSERT INTO "delivery_slot_booking" (
         "order_id", "unit_id", "slot_date", "starts", "ends", "status"
       )
       VALUES ($1, $2, $3, '14:00', '16:00', 'confirmed')`,
      [seededOrderId, km60UnitId, slotDate],
    );

    await pool.query(
      `INSERT INTO "order_status_history" (
         "order_id", "from_status", "to_status", "actor_type"
       )
       VALUES ($1, 'PAID', 'PREPARING', 'staff')`,
      [seededOrderId],
    );
  });

  test.afterAll(async () => {
    if (!pool) return;
    if (seededOrderId) {
      await pool.query(`DELETE FROM "delivery_slot_booking" WHERE "order_id" = $1`, [seededOrderId]);
      await pool.query(`DELETE FROM "stock_reservation" WHERE "reference_id" = $1`, [seededOrderId]);
      await pool.query(`DELETE FROM "order_status_history" WHERE "order_id" = $1`, [seededOrderId]);
      await pool.query(`DELETE FROM "order_item" WHERE "order_id" = $1`, [seededOrderId]);
      await pool.query(`DELETE FROM "order" WHERE "id" = $1`, [seededOrderId]);
    }
    if (seededProductId) {
      await pool.query(`DELETE FROM "stock_movement" WHERE "product_id" = $1`, [seededProductId]);
      await pool.query(`DELETE FROM "stock_balance" WHERE "product_id" = $1`, [seededProductId]);
      await pool.query(`DELETE FROM "product" WHERE "id" = $1`, [seededProductId]);
    }
    if (seededCategoryId) {
      await pool.query(`DELETE FROM "category" WHERE "id" = $1`, [seededCategoryId]);
    }
    await pool.end();
  });

  test("AC-7 & AC-8: staff dispatches with note, logs failed attempt, completes delivery, and passes axe on /admin/entregas and printable sheet (390x844)", async ({
    page,
  }) => {
    await signInNewAdmin(page);

    // 1. Open /admin/entregas at 390x844 and run axe
    await page.goto(`/admin/entregas?unit=${km60UnitId}`);
    await expect(
      page.getByRole("heading", { name: "Operação de Entregas" }),
    ).toBeVisible();
    await expect(page.getByText(`Pedido ${seededOrderNumber}`)).toBeVisible();
    await expect(page.getByText("Distância estimada")).toBeVisible();

    const entregasAxe = await new AxeBuilder({ page }).analyze();
    const entregasSerious = entregasAxe.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(entregasSerious).toEqual([]);

    // 2. Dispatch ("Saiu para entrega") with internal note
    const orderCard = page.locator("li", {
      hasText: `Pedido ${seededOrderNumber}`,
    });
    await orderCard.getByRole("button", { name: "Saiu para entrega" }).click();
    await page
      .getByLabel(/Observação interna/i)
      .fill("Motoboy Marcos (48) 99900-1122");
    await page
      .getByRole("button", { name: "Confirmar saída para entrega" })
      .click();

    await expect(
      page.getByText(`Pedido ${seededOrderNumber} marcado como "Saiu para entrega".`),
    ).toBeVisible();

    // 3. Record failed delivery attempt -> status stays "Saiu para entrega"
    await orderCard
      .getByRole("button", { name: "Entrega não concluída" })
      .click();
    await page
      .getByLabel(/Motivo \/ observação da tentativa/i)
      .fill("Portão fechado na primeira visita");
    await page.getByRole("button", { name: "Registrar tentativa" }).click();

    await expect(
      page.getByText(/Tentativa #1 registrada/i),
    ).toBeVisible();
    await expect(orderCard.getByText("1 tentativa falha")).toBeVisible();

    // 4. Open printable delivery sheet and verify AC-5 + AC-8 axe
    await page.goto(`/admin/pedidos/${seededOrderNumber}/entrega`);
    await expect(
      page.getByRole("heading", { name: `Pedido ${seededOrderNumber}` }),
    ).toBeVisible();
    await expect(page.getByText("Av. Marcolino Martins Cabral, 987")).toBeVisible();
    await expect(page.getByText("Ao lado da farmácia")).toBeVisible();
    await expect(page.getByText("(48) 99876-5432")).toBeVisible();
    await expect(page.getByText(/Pago online/i)).toBeVisible();
    await expect(page.getByText("Ligar ao chegar")).toBeVisible();
    await expect(
      page.getByText("Motoboy Marcos (48) 99900-1122"),
    ).toBeVisible();

    const mapsLink = page.getByRole("link", { name: "Abrir no mapa" });
    await expect(mapsLink).toHaveAttribute(
      "href",
      /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/,
    );
    await expect(mapsLink).toHaveAttribute("rel", "noopener noreferrer");

    const waLink = page.getByRole("link", { name: "Falar no WhatsApp" });
    await expect(waLink).toHaveAttribute(
      "href",
      /^https:\/\/wa\.me\/5548998765432\?text=/,
    );

    const bodyText = await page.locator("main").innerText();
    expect(bodyText).not.toContain(customerEmail);
    expect(bodyText).not.toContain(secretProductName);
    expect(bodyText).not.toContain("58,00");

    const sheetAxe = await new AxeBuilder({ page }).analyze();
    const sheetSerious = sheetAxe.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(sheetSerious).toEqual([]);

    // 5. Return to /admin/entregas and complete delivery
    await page.goto(`/admin/entregas?unit=${km60UnitId}`);
    const updatedCard = page.locator("li", {
      hasText: `Pedido ${seededOrderNumber}`,
    });
    await updatedCard.getByRole("button", { name: "Concluir entrega" }).click();
    await page.getByRole("button", { name: "Confirmar conclusão" }).click();

    await expect(
      page.getByText(`Entrega do pedido ${seededOrderNumber} concluída.`),
    ).toBeVisible();
  });
});
