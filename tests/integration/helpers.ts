import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { unit, type UnitRow } from "@/lib/db/schema";
import { createFixedClock, type Clock } from "@/lib/time";
import type { IntegrationDbContext } from "./setup";

export const DEFAULT_TEST_ISO = "2026-12-01T15:00:00.000Z";

export function makeTestClock(isoUtc: string = DEFAULT_TEST_ISO): Clock {
  return createFixedClock(isoUtc);
}

const PRESERVED_PUBLIC_TABLES = new Set([
  "unit",
  "unit_profile",
  "unit_hours",
  "__drizzle_migrations",
]);

/**
 * Truncates all tables in the `public` schema using the `migrator` role,
 * preserving reference table `unit` and Drizzle migration control tables.
 */
export async function resetDatabase(ctx: IntegrationDbContext): Promise<void> {
  const result = await ctx.migratorPool.query<{ tablename: string }>(
    `SELECT tablename
     FROM pg_tables
     WHERE schemaname = 'public'`,
  );

  const tablesToTruncate = result.rows
    .map((row) => row.tablename)
    .filter((name) => !PRESERVED_PUBLIC_TABLES.has(name));

  if (tablesToTruncate.length > 0) {
    const quoted = tablesToTruncate
      .map((name) => `"public"."${name.replace(/"/g, '""')}"`)
      .join(", ");

    await ctx.migratorPool.query(
      `TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE;`,
    );
  }

  // Remove unidades sintéticas; mantém só as de referência.
  await ctx.migratorPool.query(
    `DELETE FROM "unit" WHERE "slug" NOT IN ('km60', 'morrotes')`,
  );
}

/**
 * Returns one of the seeded reference units (`km60` or `morrotes`).
 */
export async function getSeededUnit(
  ctx: IntegrationDbContext,
  slug: "km60" | "morrotes" = "km60",
): Promise<UnitRow> {
  const [row] = await ctx.appDb
    .select()
    .from(unit)
    .where(eq(unit.slug, slug))
    .limit(1);

  if (!row) {
    throw new Error(`Seeded unit "${slug}" not found. Did migrations run?`);
  }

  return row;
}

export interface MakeUnitOverrides {
  slug?: string;
  name?: string;
  shortName?: string;
  active?: boolean;
}

/**
 * Inserts a synthetic unit using `migratorPool` (since `app` has SELECT-only on `unit`).
 * Caller is responsible for cleaning up synthetic units if needed.
 */
export async function makeUnit(
  ctx: IntegrationDbContext,
  overrides?: MakeUnitOverrides,
): Promise<UnitRow> {
  const suffix = randomUUID().slice(0, 8);
  const slug = overrides?.slug ?? `test-unit-${suffix}`;
  const name = overrides?.name ?? `Unidade Teste ${suffix}`;
  const shortName = overrides?.shortName ?? `Teste ${suffix}`;
  const active = overrides?.active ?? true;

  const result = await ctx.migratorPool.query<{
    id: string;
    slug: string;
    name: string;
    short_name: string;
    active: boolean;
    created_at: Date;
  }>(
    `INSERT INTO "unit" ("slug", "name", "short_name", "active")
     VALUES ($1, $2, $3, $4)
     RETURNING id, slug, name, short_name, active, created_at`,
    [slug, name, shortName, active],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error("Failed to insert synthetic unit");
  }

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    shortName: row.short_name,
    active: row.active,
    createdAt: row.created_at,
  };
}

/**
 * Inserts a synthetic unit along with a synthetic `unit_profile` and `unit_hours`
 * so tests can safely mutate unit settings/hours/kill switch without touching
 * the seeded reference units (`km60`, `morrotes`).
 */
export async function makeUnitWithProfile(
  ctx: IntegrationDbContext,
  overrides?: MakeUnitOverrides,
): Promise<UnitRow> {
  const created = await makeUnit(ctx, overrides);

  await ctx.migratorPool.query(
    `INSERT INTO "unit_profile" (
       "unit_id", "address_line", "neighborhood", "city", "state", "cep",
       "phone", "whatsapp", "pickup_enabled", "delivery_enabled", "temporarily_closed"
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, false, false)`,
    [
      created.id,
      "Rua Teste Sintético, 100",
      "Centro",
      "Tubarão",
      "SC",
      "88701-000",
      "5548999990000",
      "5548999990000",
    ],
  );

  await ctx.migratorPool.query(
    `INSERT INTO "unit_hours" ("unit_id", "weekday", "opens", "closes")
     VALUES ($1, 1, '08:00', '12:00'), ($1, 1, '13:30', '18:00')`,
    [created.id],
  );

  return created;
}

export interface MakeOrderOverrides {
  unitId: string;
  productId: string;
  quantity?: number;
  unitPriceCents?: number;
  status?:
    | "PENDING_CONFIRMATION"
    | "AWAITING_PAYMENT"
    | "CONFIRMED_PAY_AT_STORE"
    | "PAID"
    | "PREPARING"
    | "READY"
    | "OUT_FOR_DELIVERY"
    | "COMPLETED"
    | "REJECTED"
    | "EXPIRED"
    | "CANCELLED"
    | "REFUNDED";
  fulfillmentType?: "pickup" | "delivery";
  paymentMode?: "online" | "pay_at_store";
  customerId?: string | null;
  paidAt?: Date | null;
}

/**
 * Inserts a synthetic order + order_item directly for integration tests (F3a-01+).
 */
export async function makeOrder(
  ctx: IntegrationDbContext,
  overrides: MakeOrderOverrides,
): Promise<{ id: string; number: string; publicId: string; itemId: string }> {
  const qty = overrides.quantity ?? 2;
  const price = overrides.unitPriceCents ?? 2500;
  const total = qty * price;
  const status = overrides.status ?? "PENDING_CONFIRMATION";
  const fulfillmentType = overrides.fulfillmentType ?? "pickup";
  const paymentMode = overrides.paymentMode ?? "pay_at_store";

  const seqRes = await ctx.migratorPool.query<{ seq: string }>(
    `SELECT nextval('public.order_number_seq')::text AS seq`,
  );
  const num = `SL-${String(seqRes.rows[0]?.seq ?? "1").padStart(6, "0")}`;
  const publicId = randomUUID().replace(/-/g, "").slice(0, 22);
  const idemKey = `make-order-${randomUUID()}`;

  const orderRes = await ctx.migratorPool.query<{ id: string }>(
    `INSERT INTO "order" (
       "number", "public_id", "unit_id", "customer_id",
       "contact_name", "contact_email", "contact_phone",
       "fulfillment_type", "payment_mode", "status",
       "subtotal_cents", "discount_cents", "shipping_cents", "total_cents",
       "paid_at", "idempotency_key", "request_hash"
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,0,$11,$12,$13,$14)
     RETURNING id`,
    [
      num,
      publicId,
      overrides.unitId,
      overrides.customerId ?? null,
      "Cliente Sintético",
      "sintetico@example.test",
      "48999990000",
      fulfillmentType,
      paymentMode,
      status,
      total,
      overrides.paidAt ?? null,
      idemKey,
      `hash-${randomUUID()}`,
    ],
  );
  const orderId = orderRes.rows[0]!.id;

  const itemRes = await ctx.migratorPool.query<{ id: string }>(
    `INSERT INTO "order_item" (
       "order_id", "product_id", "name_snapshot",
       "unit_price_cents", "original_quantity", "quantity", "line_total_cents"
     ) VALUES ($1, $2, 'Produto Teste', $3, $4, $4, $5)
     RETURNING id`,
    [orderId, overrides.productId, price, qty, total],
  );

  return {
    id: orderId,
    number: num,
    publicId,
    itemId: itemRes.rows[0]!.id,
  };
}
