import { createHash, randomBytes, randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { hashNormalizedAddress, hashRouteKey } from "@/modules/fulfillment/geo";

const DATABASE_MIGRATOR_URL = process.env.DATABASE_MIGRATOR_URL;

test.describe("F3d-03 AC-9: mobile 390x844 delivery checkout with Pix (fake) & masked order page", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !DATABASE_MIGRATOR_URL,
    "Requires DATABASE_MIGRATOR_URL to seed delivery checkout E2E fixtures",
  );

  let pool: Pool;
  const runId = randomUUID().slice(0, 8);
  const prodSlug = `e2e-f3d03-hidratante-${runId}`;
  const catSlug = `e2e-f3d03-cosmeticos-${runId}`;
  let km60UnitId = "";
  let seededProductId = "";

  // Snapshot of global/unit settings and unit_profile to restore cleanly in afterAll
  let prevPixEnabled: unknown = null;
  let prevPixProvider: unknown = null;
  let prevDeliveryEnabled: unknown = null;
  let prevUnitProfile: { exists: boolean; lat: string | null; lng: string | null } =
    { exists: false, lat: null, lng: null };

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_MIGRATOR_URL });

    const km60Res = await pool.query<{ id: string }>(
      `SELECT id FROM "unit" WHERE "slug" = 'km60' LIMIT 1`,
    );
    km60UnitId = km60Res.rows[0]!.id;

    // Save previous values
    const prevRows = await pool.query<{
      key: string;
      scope: string;
      value: unknown;
    }>(
      `SELECT "key", "scope", "value" FROM "app_setting"
       WHERE ("key" IN ('payments.pix.enabled', 'payments.pix.provider') AND "scope" = 'global')
          OR ("key" = 'delivery.enabled' AND "scope" = 'unit' AND "scope_id" = $1)`,
      [km60UnitId],
    );
    for (const r of prevRows.rows) {
      if (r.key === "payments.pix.enabled") prevPixEnabled = r.value;
      if (r.key === "payments.pix.provider") prevPixProvider = r.value;
      if (r.key === "delivery.enabled") prevDeliveryEnabled = r.value;
    }

    // Snapshot and upsert unit coordinates on km60 (REV-2: resilient even if unit_profile was truncated)
    const prevProfileRes = await pool.query<{ lat: string | null; lng: string | null }>(
      `SELECT "lat", "lng" FROM "unit_profile" WHERE "unit_id" = $1 LIMIT 1`,
      [km60UnitId],
    );
    if (prevProfileRes.rows[0]) {
      prevUnitProfile = {
        exists: true,
        lat: prevProfileRes.rows[0].lat,
        lng: prevProfileRes.rows[0].lng,
      };
    }

    const unitLat = -28.481;
    const unitLng = -49.006;
    await pool.query(
      `INSERT INTO "unit_profile" (
         "unit_id", "address_line", "neighborhood", "city", "state", "cep",
         "lat", "lng", "phone", "whatsapp"
       )
       VALUES (
         $1, 'Rod. Norberto Brunato, 123', 'KM 60', 'Tubarão', 'SC', '88708-000',
         $2, $3, '(48) 3622-0001', '5548999990001'
       )
       ON CONFLICT ("unit_id") DO UPDATE
         SET "lat" = EXCLUDED."lat", "lng" = EXCLUDED."lng"`,
      [km60UnitId, unitLat.toFixed(6), unitLng.toFixed(6)],
    );

    // Enable store, checkout, fake Pix, and delivery on km60
    await pool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
       VALUES
         ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
         ('orders.maxOpenPerCustomer', 'global', '00000000-0000-0000-0000-000000000000', '20'::jsonb, 1),
         ('payments.pix.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
         ('payments.pix.provider', 'global', '00000000-0000-0000-0000-000000000000', '"fake"'::jsonb, 1),
         ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1),
         ('unit.temporarilyClosed', 'unit', $1, 'false'::jsonb, 1),
         ('delivery.enabled', 'unit', $1, 'true'::jsonb, 1),
         ('delivery.maxDistanceM', 'unit', $1, '10000'::jsonb, 1),
         ('delivery.minFeeCents', 'unit', $1, '500'::jsonb, 1),
         ('delivery.freeAboveCents', 'unit', $1, '50000'::jsonb, 1),
         ('delivery.leadTimeMinutes', 'unit', $1, '30'::jsonb, 1),
         ('delivery.cutoffMinutes', 'unit', $1, '30'::jsonb, 1)
       ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = EXCLUDED."value", "version" = "app_setting"."version" + 1`,
      [km60UnitId],
    );

    // Seed fee bands & slot rules for km60 (Mon..Sat 08:00-12:00 & 14:00-18:00)
    await pool.query(`DELETE FROM "delivery_fee_band" WHERE "unit_id" = $1`, [
      km60UnitId,
    ]);
    await pool.query(
      `INSERT INTO "delivery_fee_band" ("unit_id", "max_distance_m", "fee_cents", "sort")
       VALUES ($1, 3000, 790, 0), ($1, 10000, 1490, 1)`,
      [km60UnitId],
    );

    await pool.query(`DELETE FROM "delivery_slot_rule" WHERE "unit_id" = $1`, [
      km60UnitId,
    ]);
    for (const weekday of [1, 2, 3, 4, 5, 6]) {
      await pool.query(
        `INSERT INTO "delivery_slot_rule" ("unit_id", "weekday", "starts", "ends", "slot_minutes", "capacity")
         VALUES ($1, $2, '08:00', '12:00', 120, 10), ($1, $2, '14:00', '18:00', 120, 10)`,
        [km60UnitId, weekday],
      );
    }

    // Pre-seed geocode_cache & route_cache for CEP 88701-000, number 100 (deterministic, zero ORS calls)
    const destLat = -28.475;
    const destLng = -49.005;
    const geoHash = hashNormalizedAddress(
      {
        cep: "88701000",
        street: "Avenida Marcolino Martins Cabral",
        number: "100",
        city: "Tubarão",
        state: "SC",
      },
      "ors",
    );
    const routeHash = hashRouteKey(
      { lat: unitLat, lng: unitLng },
      { lat: destLat, lng: destLng },
      "ors",
    );
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await pool.query(
      `INSERT INTO "geocode_cache" ("key_hash", "lat", "lng", "provider", "precision", "expires_at")
       VALUES ($1, $2, $3, 'ors', 'address', $4)
       ON CONFLICT ("key_hash") DO UPDATE SET "lat" = EXCLUDED."lat", "lng" = EXCLUDED."lng", "expires_at" = EXCLUDED."expires_at"`,
      [geoHash, destLat.toFixed(6), destLng.toFixed(6), expiresAt],
    );
    await pool.query(
      `INSERT INTO "route_cache" ("key_hash", "distance_m", "duration_s", "provider", "expires_at")
       VALUES ($1, 2400, 360, 'ors', $2)
       ON CONFLICT ("key_hash") DO UPDATE SET "distance_m" = EXCLUDED."distance_m", "expires_at" = EXCLUDED."expires_at"`,
      [routeHash, expiresAt],
    );

    // Seed published product + stock
    const catRes = await pool.query<{ id: string }>(
      `INSERT INTO "category" ("slug", "name", "sellable", "published")
       VALUES ($1, 'Cosméticos F3d-03', true, true)
       ON CONFLICT ("slug") DO UPDATE SET "sellable" = true, "published" = true
       RETURNING id`,
      [catSlug],
    );
    const prodRes = await pool.query<{ id: string }>(
      `INSERT INTO "product" ("slug", "name", "description", "category_id", "price_cents", "max_per_cart", "status", "published_once")
       VALUES ($1, 'Hidratante Corporal F3d-03 200ml', 'Hidratante corporal suave para uso diário.', $2, 5490, 5, 'published', true)
       ON CONFLICT ("slug") DO UPDATE SET "status" = 'published', "price_cents" = 5490
       RETURNING id`,
      [prodSlug, catRes.rows[0]!.id],
    );
    seededProductId = prodRes.rows[0]!.id;

    await pool.query(
      `INSERT INTO "stock_level" ("unit_id", "product_id", "on_hand", "version")
       VALUES ($1, $2, 20, 1)
       ON CONFLICT ("unit_id", "product_id") DO UPDATE SET "on_hand" = 20`,
      [km60UnitId, seededProductId],
    );
  });

  test.afterAll(async () => {
    if (pool) {
      await pool.query(
        `DELETE FROM "rate_limit" WHERE "key" LIKE 'checkout_%' OR "key" LIKE 'quote_%' OR "key" LIKE 'delivery_slots:%'`,
      );
      await pool.query(
        `UPDATE "product" SET "status" = 'draft' WHERE "slug" = $1`,
        [prodSlug],
      );
      await pool.query(
        `UPDATE "category" SET "published" = false WHERE "slug" = $1`,
        [catSlug],
      );
      await pool.query(
        `UPDATE "app_setting" SET "value" = $2::jsonb WHERE "key" = 'delivery.enabled' AND "scope" = 'unit' AND "scope_id" = $1`,
        [km60UnitId, JSON.stringify(prevDeliveryEnabled ?? false)],
      );
      if (prevPixEnabled !== null) {
        await pool.query(
          `UPDATE "app_setting" SET "value" = $1::jsonb WHERE "key" = 'payments.pix.enabled' AND "scope" = 'global'`,
          [JSON.stringify(prevPixEnabled)],
        );
      }
      if (prevPixProvider !== null) {
        await pool.query(
          `UPDATE "app_setting" SET "value" = $1::jsonb WHERE "key" = 'payments.pix.provider' AND "scope" = 'global'`,
          [JSON.stringify(prevPixProvider)],
        );
      }
      if (km60UnitId) {
        if (prevUnitProfile.exists) {
          await pool.query(
            `UPDATE "unit_profile" SET "lat" = $2, "lng" = $3 WHERE "unit_id" = $1`,
            [km60UnitId, prevUnitProfile.lat, prevUnitProfile.lng],
          );
        } else {
          await pool.query(
            `DELETE FROM "unit_profile" WHERE "unit_id" = $1`,
            [km60UnitId],
          );
        }
      }
      await pool.end();
    }
  });

  test("AC-9: mobile 390x844 full delivery checkout -> masked /pedido/[publicId] -> fake Pix /pagar/[publicId] + axe", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    await pool.query(
      `DELETE FROM "rate_limit" WHERE "key" LIKE 'checkout_%' OR "key" LIKE 'quote_%' OR "key" LIKE 'delivery_slots:%'`,
    );

    // 1. Add product to cart
    await page.goto(`/produtos/${prodSlug}`);
    const addBtn = page
      .getByRole("button", {
        name: /Adicionar Hidratante Corporal F3d-03 200ml ao carrinho/i,
      })
      .first();
    await expect(addBtn).toBeVisible();
    await addBtn.click();
    await expect(page.getByTestId("mini-cart-count")).toHaveText("1");

    // 2. Navigate to /checkout and select Entrega
    await page.goto("/checkout");
    await expect(
      page.getByRole("heading", { name: "Finalizar pedido" }),
    ).toBeVisible();

    const deliveryRadio = page.locator(
      'input[name="fulfillmentType"][value="delivery"]',
    );
    await expect(deliveryRadio).toBeEnabled();
    await deliveryRadio.check();

    // AC-5: pay_at_store radio is NOT offered when delivery is selected
    await expect(
      page.locator('input[name="paymentMode"][value="pay_at_store"]'),
    ).toHaveCount(0);

    // 3. Fill delivery address and calculate fee
    await page.locator("#delivery-cep").fill("88701-000");
    await page.locator("#delivery-number").fill("100");
    await page.locator("#delivery-complement").fill("Apto 404");
    await page.locator("#delivery-reference").fill("Portão secreto azul");
    await page.getByRole("button", { name: "Calcular frete" }).click();

    await expect(page.getByText(/Entrega disponível/)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText(/R\$\s*7,90/).first()).toBeVisible();
    await expect(page.getByText(/R\$\s*62,80/).first()).toBeVisible();

    // 4. Select first available delivery slot
    const firstSlotRadio = page.locator('input[name="deliverySlot"]').first();
    await expect(firstSlotRadio).toBeAttached({ timeout: 10_000 });
    await firstSlotRadio.click({ force: true });

    // Axe accessibility check on /checkout (mobile 390x844) with delivery UI expanded
    const checkoutAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(
      checkoutAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    // 5. Fill contact details & accept terms
    await page.locator("#checkout-name").fill("Cliente Entrega E2E");
    await page
      .locator("#checkout-email")
      .fill(`e2e-del-${runId}@example.test`);
    await page.locator("#checkout-phone").fill("(48) 99999-8877");
    await page.locator("#checkout-accept-terms").check();

    // Intercept outgoing checkout POST requests to assert client never sends shippingCents/distanceM/approx
    const capturedCheckoutBodies: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().includes("/checkout")) {
        const body = req.postData();
        if (body) capturedCheckoutBodies.push(body);
      }
    });

    await page
      .getByRole("button", { name: "Enviar pedido para confirmação" })
      .click();

    await expect(page).toHaveURL(/\/pedido\/[A-Za-z0-9_-]+$/, {
      timeout: 15_000,
    });

    const submittedPayload = capturedCheckoutBodies.join("\n");
    expect(submittedPayload).not.toContain("shippingCents");
    expect(submittedPayload).not.toContain("feeCents");
    expect(submittedPayload).not.toContain("distanceM");
    expect(submittedPayload).not.toContain("deliveryApprox");

    // 6. Verify /pedido/[publicId] shows masked address, slot, shipping, total, and NO sensitive address fields
    await expect(page.getByText("Entrega em domicílio").first()).toBeVisible();
    await expect(
      page.getByText(/Avenida Marcolino Martins Cabral — Centro, Tubarão\/SC/),
    ).toBeVisible();
    await expect(page.getByText(/Janela agendada:/)).toBeVisible();
    await expect(page.getByText(/R\$\s*7,90/).first()).toBeVisible();
    await expect(page.getByText(/R\$\s*62,80/).first()).toBeVisible();

    const bodyText = await page.locator("main").innerText();
    expect(bodyText).not.toContain("Apto 404");
    expect(bodyText).not.toContain("88701");
    expect(bodyText).not.toContain("Portão secreto azul");

    const orderAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(
      orderAxe.violations.filter(
        (v) => v.impact === "serious" || v.impact === "critical",
      ),
    ).toEqual([]);

    // 7. Confirm order (simulate staff confirmation + active reservation) and pay via Fake Pix on /pagar/[publicId]
    const publicId = page.url().split("/pedido/")[1]!;
    const orderRes = await pool.query<{ id: string; total_cents: number }>(
      `SELECT id, total_cents FROM "order" WHERE "public_id" = $1 LIMIT 1`,
      [publicId],
    );
    const orderId = orderRes.rows[0]!.id;
    expect(orderRes.rows[0]!.total_cents).toBe(6280);

    const payExpiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await pool.query(
      `UPDATE "order" SET "status" = 'AWAITING_PAYMENT', "confirmed_at" = now(), "expires_at" = $2 WHERE "id" = $1`,
      [orderId, payExpiresAt],
    );
    await pool.query(
      `INSERT INTO "stock_reservation" ("unit_id", "product_id", "qty", "reference_type", "reference_id", "status", "expires_at")
       VALUES ($1, $2, 1, 'order', $3, 'active', $4)`,
      [km60UnitId, seededProductId, orderId, payExpiresAt],
    );

    const rawPayToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(rawPayToken, "utf8").digest();
    await pool.query(
      `INSERT INTO "order_access_token" ("order_id", "token_hash", "scopes", "label", "expires_at")
       VALUES ($1, $2, ARRAY['view','pay'], 'e2e-pay', $3)`,
      [orderId, tokenHash, payExpiresAt],
    );

    await page.goto(`/acesso/${rawPayToken}`);
    await expect(page).toHaveURL(new RegExp(`/pagar/${publicId}$`), {
      timeout: 10_000,
    });
    await expect(page.getByText(/R\$\s*62,80/).first()).toBeVisible();

    await page.getByRole("button", { name: "Gerar Pix" }).click();
    await expect(page.getByTestId("pix-qr-image")).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByLabel("Código Pix copia e cola")).toBeVisible();
  });
});
