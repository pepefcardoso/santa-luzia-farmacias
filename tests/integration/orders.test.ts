import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, domainEvent } from "@/lib/db/schema";
import { job } from "@/modules/jobs/schema";
import { isErr, isOk } from "@/lib/result";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { productImage } from "@/modules/catalog/schema";
import type { CustomerActor, StaffActor } from "@/modules/identity/dto";
import { ANON_ACTOR } from "@/modules/identity/queries";
import { applyStock, expireReservations } from "@/modules/inventory/commands";
import { getStock } from "@/modules/inventory/queries";
import { stockMovement, stockReservation } from "@/modules/inventory/schema";
import {
  cancelOrder,
  completeOrder,
  confirmOrder,
  createOrder,
  expireOrder,
  markPaid,
  markReady,
  placeOrder,
  recordStorePayment,
  rejectOrder,
  reopenOrder,
  reviseOrder,
  startPreparing,
} from "@/modules/orders/commands";
import { SYSTEM_ACTOR } from "@/modules/orders/policies";
import { getOrderDetail, listOrders } from "@/modules/orders/queries";
import {
  order,
  orderRevision,
  orderStatusHistory,
} from "@/modules/orders/schema";
import { setSetting } from "@/modules/settings/commands";
import { makeOrder, makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaff(
  role: "attendant" | "manager" | "admin",
  unitIds: string[],
): StaffActor {
  return {
    realm: "staff",
    id: randomUUID(),
    name: `Staff ${role}`,
    email: `${role}@santaluzia.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

function makeCustomer(id = randomUUID()): CustomerActor {
  return {
    realm: "customer",
    id,
    name: "Cliente Teste",
    email: "cliente@example.test",
    emailVerified: true,
  };
}

async function getOnHand(
  actor: StaffActor,
  unitId: string,
  productId: string,
  ctx: IntegrationDbContext,
): Promise<number> {
  const res = await getStock(actor, productId, { db: ctx.appDb });
  if (isErr(res)) throw new Error(res.error.message);
  return res.value.find((s) => s.unitId === unitId)?.onHand ?? 0;
}

async function seedUnitAndProduct(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  options?: { priceCents?: number; onHand?: number; slug?: string },
) {
  const unitRow = await makeUnitWithProfile(ctx, { slug: options?.slug });
  await ctx.migratorPool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1)
     ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'true'::jsonb`,
  );
  await setSetting(admin, "checkout.enabled", true, {
    unitId: unitRow.id,
    db: ctx.appDb,
  });

  const catRes = await createCategory(
    admin,
    {
      name: `Perfumaria ${randomUUID().slice(0, 6)}`,
      sellable: true,
      published: true,
      requiresReview: false,
    },
    { db: ctx.appDb },
  );
  if (isErr(catRes)) throw new Error(catRes.error.message);

  const prodRes = await createProduct(
    admin,
    {
      name: "Shampoo Neutro 300ml",
      description:
        "Shampoo neutro hidratante para uso diário em testes de integração de pedidos.",
      categoryId: catRes.value.id,
      maxPerCart: 10,
    },
    { db: ctx.appDb },
  );
  if (isErr(prodRes)) throw new Error(prodRes.error.message);

  await ctx.appDb.insert(productImage).values({
    productId: prodRes.value.id,
    storageKey: `products/${prodRes.value.id}/primary.webp`,
    width: 800,
    height: 800,
    alt: "Imagem sintética",
    sort: 0,
    isPrimary: true,
  });

  const priceRes = await updateProductPrice(
    admin,
    {
      productId: prodRes.value.id,
      priceCents: options?.priceCents ?? 2500,
    },
    { db: ctx.appDb },
  );
  if (isErr(priceRes)) throw new Error(priceRes.error.message);

  const pubRes = await publishProduct(
    admin,
    { productId: prodRes.value.id },
    { db: ctx.appDb },
  );
  if (isErr(pubRes)) throw new Error(pubRes.error.message);

  const onHand = options?.onHand ?? 10;
  if (onHand > 0) {
    const stockRes = await applyStock(ctx.appDb, {
      unitId: unitRow.id,
      productId: prodRes.value.id,
      newOnHand: onHand,
      reason: "MANUAL_EDIT",
      actorId: admin.id,
    });
    if (isErr(stockRes)) throw new Error(stockRes.error.message);
  }

  return { unitId: unitRow.id, productId: prodRes.value.id };
}

describe.skipIf(!hasDatabase)(
  "F3a-01 Order domain, state machine, reservations, and security (integration)",
  () => {
    let ctx: IntegrationDbContext;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    afterAll(async () => {
      if (ctx) {
        await ctx.cleanup();
      }
    });

    it("F3a-01 AC-2, AC-14, AC-22, AC-24: idempotency, conflict, 3a guards, and PII-free events/audit", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        priceCents: 3200,
        onHand: 10,
      });

      // AC-22: delivery and online rejected in 3a
      const delivRes = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "delivery",
          paymentMode: "pay_at_store",
          contact: {
            name: "Ana Sigilosa",
            email: "ana.sigilosa@example.test",
            phone: "48999991234",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: "idem-deliv-0001",
        },
        { db: ctx.appDb },
      );
      expect(isErr(delivRes) && delivRes.error.code).toBe("FulfillmentUnavailable");

      const onlineRes = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "online",
          contact: {
            name: "Ana Sigilosa",
            email: "ana.sigilosa@example.test",
            phone: "48999991234",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: "idem-online-0001",
        },
        { db: ctx.appDb },
      );
      expect(isErr(onlineRes) && onlineRes.error.code).toBe(
        "PaymentMethodUnavailable",
      );

      // AC-2: create + idempotent replay returns same order without duplicating items
      const payload = {
        unitId,
        fulfillmentType: "pickup" as const,
        paymentMode: "pay_at_store" as const,
        contact: {
          name: "Ana Sigilosa",
          email: "ANA.SIGILOSA@example.test",
          phone: "48999991234",
        },
        note: "Tocar campainha da esquina",
        items: [{ productId, quantity: 2 }],
        idempotencyKey: "idem-pickup-0001",
      };

      const first = await createOrder(ANON_ACTOR, payload, { db: ctx.appDb });
      expect(isOk(first)).toBe(true);
      if (!isOk(first)) return;
      expect(first.value.totalCents).toBe(6400);
      expect(first.value.items).toHaveLength(1);
      expect(first.value.contactEmail).toBe("ana.sigilosa@example.test");

      const replay = await createOrder(ANON_ACTOR, payload, { db: ctx.appDb });
      expect(isOk(replay)).toBe(true);
      if (isOk(replay)) {
        expect(replay.value.id).toBe(first.value.id);
        expect(replay.value.items).toHaveLength(1);
      }

      // AC-14: same idempotencyKey with different items -> IdempotencyConflict
      const conflict = await createOrder(
        ANON_ACTOR,
        { ...payload, items: [{ productId, quantity: 3 }] },
        { db: ctx.appDb },
      );
      expect(isErr(conflict) && conflict.error.code).toBe("IdempotencyConflict");

      // AC-24: domain_event, audit_log, and job NEVER contain name, email, phone, or note
      const events = await ctx.appDb.select().from(domainEvent);
      const audits = await ctx.appDb.select().from(auditLog);
      const jobs = await ctx.appDb.select().from(job);
      const serialized = JSON.stringify({ events, audits, jobs }).toLowerCase();
      expect(serialized).not.toContain("ana sigilosa");
      expect(serialized).not.toContain("ana.sigilosa@example.test");
      expect(serialized).not.toContain("48999991234");
      expect(serialized).not.toContain("campainha");
    });

    it("F3a-01 AC-4 & AC-5: confirmOrder checks stock atomically and handles concurrent confirmations", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        priceCents: 2000,
        onHand: 2,
      });
      const attendant = makeStaff("attendant", [unitId]);

      // Order requesting 3 while on_hand is 2 -> AC-4: stays PENDING_CONFIRMATION, zero reservation
      const overOrder = await makeOrder(ctx, {
        unitId,
        productId,
        quantity: 3,
      });
      const failedConfirm = await confirmOrder(attendant, overOrder.id, {
        db: ctx.appDb,
      });
      expect(isErr(failedConfirm) && failedConfirm.error.code).toBe(
        "InsufficientStock",
      );
      const resRows = await ctx.appDb
        .select()
        .from(stockReservation)
        .where(eq(stockReservation.referenceId, overOrder.id));
      expect(resRows).toHaveLength(0);

      // AC-5: two concurrent confirmations -> exactly one wins, other gets StaleTransition
      const validOrder = await makeOrder(ctx, {
        unitId,
        productId,
        quantity: 2,
      });
      const [r1, r2] = await Promise.all([
        confirmOrder(attendant, validOrder.id, { db: ctx.appDb }),
        confirmOrder(attendant, validOrder.id, { db: ctx.appDb }),
      ]);
      const okCount = [r1, r2].filter((r) => isOk(r)).length;
      const staleCount = [r1, r2].filter(
        (r) => isErr(r) && r.error.code === "StaleTransition",
      ).length;
      expect(okCount).toBe(1);
      expect(staleCount).toBe(1);

      const reservations = await ctx.appDb
        .select()
        .from(stockReservation)
        .where(eq(stockReservation.referenceId, validOrder.id));
      expect(reservations).toHaveLength(1);
    });

    it("F3a-01 AC-6, AC-16, AC-18, AC-19, AC-20: reviseOrder rules, startPreparing extension, and race with markReady", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        priceCents: 1000,
        onHand: 10,
      });
      const attendant = makeStaff("attendant", [unitId]);
      const now = new Date("2026-12-04T12:00:00.000Z");
      const clock = { now: () => now };

      const ord = await makeOrder(ctx, {
        unitId,
        productId,
        quantity: 4,
        unitPriceCents: 1500,
      });
      await confirmOrder(attendant, ord.id, { db: ctx.appDb, clock });

      // AC-18: reviseOrder in CONFIRMED_PAY_AT_STORE is rejected
      const revConfirmed = await reviseOrder(
        attendant,
        {
          orderId: ord.id,
          expectedRevision: 0,
          reasonCode: "out_of_stock",
          adjustments: [{ itemId: ord.itemId, newQuantity: 3 }],
        },
        { db: ctx.appDb, clock },
      );
      expect(isErr(revConfirmed) && revConfirmed.error.code).toBe(
        "InvalidTransition",
      );

      // AC-16: startPreparing extends reservation so expireReservations 30d later does NOT release it
      const prep = await startPreparing(attendant, ord.id, {
        db: ctx.appDb,
        clock,
      });
      expect(isOk(prep)).toBe(true);

      const thirtyDaysLater = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1_000);
      await expireReservations(ctx.appDb, thirtyDaysLater);

      const [activeRes] = await ctx.appDb
        .select()
        .from(stockReservation)
        .where(eq(stockReservation.referenceId, ord.id));
      expect(activeRes?.status).toBe("active");

      // AC-19: reducing total to 0 -> EmptyOrder
      const zeroRev = await reviseOrder(
        attendant,
        {
          orderId: ord.id,
          expectedRevision: 0,
          reasonCode: "out_of_stock",
          adjustments: [{ itemId: ord.itemId, newQuantity: 0 }],
        },
        { db: ctx.appDb, clock },
      );
      expect(isErr(zeroRev) && zeroRev.error.code).toBe("EmptyOrder");

      // AC-6: reducing 4 -> 3 succeeds, adjusts reservation to 3, writes order_revision
      const okRev = await reviseOrder(
        attendant,
        {
          orderId: ord.id,
          expectedRevision: 0,
          reasonCode: "out_of_stock",
          adjustments: [{ itemId: ord.itemId, newQuantity: 3 }],
        },
        { db: ctx.appDb, clock },
      );
      expect(isOk(okRev)).toBe(true);
      const [adjRes] = await ctx.appDb
        .select()
        .from(stockReservation)
        .where(eq(stockReservation.referenceId, ord.id));
      expect(adjRes?.qty).toBe(3);

      // AC-20: race reviseOrder x markReady -> both serialize via FOR UPDATE, reservation consistent
      const [raceRev, raceReady] = await Promise.all([
        reviseOrder(
          attendant,
          {
            orderId: ord.id,
            expectedRevision: 1,
            reasonCode: "damaged",
            adjustments: [{ itemId: ord.itemId, newQuantity: 2 }],
          },
          { db: ctx.appDb, clock },
        ),
        markReady(attendant, ord.id, { db: ctx.appDb, clock }),
      ]);
      expect(isOk(raceReady)).toBe(true);
      const [finalOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, ord.id));
      expect(finalOrder?.status).toBe("READY");
      const [finalRes] = await ctx.appDb
        .select()
        .from(stockReservation)
        .where(eq(stockReservation.referenceId, ord.id));
      expect(finalRes?.status).toBe("committed");
      // If revision won before markReady, qty=2 & stock=8; if markReady won first, rev failed & stock=7
      const stockAfter = await getOnHand(admin, unitId, productId, ctx);
      expect(stockAfter).toBe(isOk(raceRev) ? 8 : 7);
    });

    it("F3a-01 AC-7, AC-8, AC-9, AC-17: markReady shortfall, completeOrder payment guard, cancelOrder returnStock", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        priceCents: 1500,
        onHand: 5,
      });
      const attendant = makeStaff("attendant", [unitId]);

      const ord = await makeOrder(ctx, {
        unitId,
        productId,
        quantity: 4,
        unitPriceCents: 1500,
      });
      await confirmOrder(attendant, ord.id, { db: ctx.appDb });
      await startPreparing(attendant, ord.id, { db: ctx.appDb });

      // Physical count drops on_hand to 2 below reserved 4 -> AC-17: markReady still succeeds with shortfall
      await applyStock(ctx.appDb, {
        unitId,
        productId,
        newOnHand: 2,
        reason: "MANUAL_EDIT",
        actorId: admin.id,
      });

      const readyRes = await markReady(attendant, ord.id, { db: ctx.appDb });
      expect(isOk(readyRes)).toBe(true);
      if (!isOk(readyRes)) return;
      expect(readyRes.value.shortfall).toEqual([{ productId, missing: 2 }]);
      expect(await getOnHand(admin, unitId, productId, ctx)).toBe(0);

      // AC-9: completeOrder in pay_at_store without store payment fails
      const unpaidComplete = await completeOrder(attendant, ord.id, {
        db: ctx.appDb,
      });
      expect(isErr(unpaidComplete) && unpaidComplete.error.code).toBe(
        "PaymentRequired",
      );

      await recordStorePayment(
        attendant,
        { orderId: ord.id, method: "pix", amountCents: 6000 },
        { db: ctx.appDb },
      );
      const paidComplete = await completeOrder(attendant, ord.id, {
        db: ctx.appDb,
      });
      expect(isOk(paidComplete)).toBe(true);

      // AC-8: cancelOrder after markReady with returnStock = true records ORDER_RETURNED
      const ord2 = await makeOrder(ctx, { unitId, productId, quantity: 2 });
      await applyStock(ctx.appDb, {
        unitId,
        productId,
        newOnHand: 5,
        reason: "MANUAL_EDIT",
        actorId: admin.id,
      });
      await confirmOrder(attendant, ord2.id, { db: ctx.appDb });
      await startPreparing(attendant, ord2.id, { db: ctx.appDb });
      await markReady(attendant, ord2.id, { db: ctx.appDb });
      expect(await getOnHand(admin, unitId, productId, ctx)).toBe(3);

      const cancelled = await cancelOrder(
        attendant,
        { orderId: ord2.id, reasonCode: "customer_request", returnStock: true },
        { db: ctx.appDb },
      );
      expect(isOk(cancelled)).toBe(true);
      expect(await getOnHand(admin, unitId, productId, ctx)).toBe(5);

      const movements = await ctx.appDb
        .select()
        .from(stockMovement)
        .where(eq(stockMovement.referenceId, ord2.id));
      expect(movements.some((m) => m.reason === "ORDER_RETURNED")).toBe(true);
    });

    it("F3a-01 AC-10, AC-11, AC-12, AC-21, AC-23: cross-unit NotFound, cancel paid manager-only, append-only, expire idempotent, SQL CHECKs", async () => {
      const admin = makeStaff("admin", []);
      const { unitId: unitA, productId } = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-a-ord",
        onHand: 10,
      });
      const unitB = (await makeUnitWithProfile(ctx, { slug: "unit-b-ord" })).id;

      const attendantA = makeStaff("attendant", [unitA]);
      const attendantB = makeStaff("attendant", [unitB]);
      const managerA = makeStaff("manager", [unitA]);
      const customer = makeCustomer();
      await ctx.migratorPool.query(
        `INSERT INTO "customer_user" ("id", "name", "email", "email_verified")
         VALUES ($1, $2, $3, true)`,
        [customer.id, customer.name, customer.email],
      );

      const ord = await makeOrder(ctx, {
        unitId: unitA,
        productId,
        quantity: 2,
        customerId: customer.id,
      });

      // AC-21: staff from unit B gets NotFound (NOT Forbidden) on commands & queries
      const crossConfirm = await confirmOrder(attendantB, ord.id, {
        db: ctx.appDb,
      });
      expect(isErr(crossConfirm) && crossConfirm.error.code).toBe("NotFound");

      const crossDetail = await getOrderDetail(attendantB, ord.number, {
        db: ctx.appDb,
      });
      expect(isErr(crossDetail) && crossDetail.error.code).toBe("NotFound");

      const crossList = await listOrders(
        attendantB,
        { unitId: unitA },
        { db: ctx.appDb },
      );
      expect(isErr(crossList) && crossList.error.code).toBe("NotFound");

      // AC-12: expireOrder is idempotent and releases reservation
      await confirmOrder(attendantA, ord.id, { db: ctx.appDb });
      const exp1 = await expireOrder(SYSTEM_ACTOR, ord.id, { db: ctx.appDb });
      const exp2 = await expireOrder(SYSTEM_ACTOR, ord.id, { db: ctx.appDb });
      expect(isOk(exp1)).toBe(true);
      expect(isOk(exp2)).toBe(true);
      const [relRes] = await ctx.appDb
        .select()
        .from(stockReservation)
        .where(eq(stockReservation.referenceId, ord.id));
      expect(relRes?.status).toBe("released");

      // Reopen requires manager/admin
      expect(
        isErr(await reopenOrder(attendantA, ord.id, { db: ctx.appDb })),
      ).toBe(true);
      expect(isOk(await reopenOrder(managerA, ord.id, { db: ctx.appDb }))).toBe(
        true,
      );

      // AC-10: cancelling PAID order requires manager/admin
      const paidOrd = await makeOrder(ctx, {
        unitId: unitA,
        productId,
        quantity: 1,
        status: "AWAITING_PAYMENT",
        paymentMode: "online",
      });
      await markPaid(SYSTEM_ACTOR, paidOrd.id, { db: ctx.appDb });

      const attCancelPaid = await cancelOrder(
        attendantA,
        { orderId: paidOrd.id, reasonCode: "customer_request" },
        { db: ctx.appDb },
      );
      expect(isErr(attCancelPaid) && attCancelPaid.error.code).toBe("Forbidden");

      const mgrCancelPaid = await cancelOrder(
        managerA,
        { orderId: paidOrd.id, reasonCode: "customer_request" },
        { db: ctx.appDb },
      );
      expect(isOk(mgrCancelPaid)).toBe(true);

      // AC-11: order_status_history and order_revision are append-only for role `app`
      const histRows = await ctx.appDb.select().from(orderStatusHistory);
      expect(histRows.length).toBeGreaterThan(0);
      await expect(
        ctx.appDb
          .update(orderStatusHistory)
          .set({ note: "tampered" })
          .where(eq(orderStatusHistory.id, histRows[0]!.id)),
      ).rejects.toThrow();

      await rejectOrder(
        attendantA,
        { orderId: ord.id, reasonCode: "out_of_stock" },
        { db: ctx.appDb },
      );

      const revRows = await ctx.appDb.select().from(orderRevision);
      if (revRows.length > 0) {
        await expect(
          ctx.appDb
            .delete(orderRevision)
            .where(eq(orderRevision.id, revRows[0]!.id)),
        ).rejects.toThrow();
      }

      // AC-23: SQL CHECK constraints reject inconsistent totals even via `migrator` role
      await expect(
        ctx.migratorPool.query(
          `UPDATE "order" SET "total_cents" = "subtotal_cents" + 999 WHERE "id" = $1`,
          [ord.id],
        ),
      ).rejects.toThrow();

      await expect(
        ctx.migratorPool.query(
          `UPDATE "order_item" SET "quantity" = "original_quantity" + 1 WHERE "order_id" = $1`,
          [ord.id],
        ),
      ).rejects.toThrow();
    });

    it("FX4: rejects pay_at_store order on the server when payment.payAtStoreEnabled is false", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const payload = {
        unitId,
        fulfillmentType: "pickup" as const,
        paymentMode: "pay_at_store" as const,
        contact: {
          name: "Cliente FX4",
          email: "fx4@example.test",
          phone: "48999990000",
        },
        items: [{ productId, quantity: 1 }],
        idempotencyKey: "idem-fx4-pay-at-store-off",
      };

      const disabled = await setSetting(
        admin,
        "payment.payAtStoreEnabled",
        false,
        { db: ctx.appDb },
      );
      expect(isOk(disabled)).toBe(true);

      const rejected = await createOrder(ANON_ACTOR, payload, {
        db: ctx.appDb,
      });
      expect(isErr(rejected) && rejected.error.code).toBe(
        "PaymentMethodUnavailable",
      );

      // Re-enabling restores the pay-at-store flow
      await setSetting(admin, "payment.payAtStoreEnabled", true, {
        db: ctx.appDb,
      });
      const accepted = await createOrder(ANON_ACTOR, payload, {
        db: ctx.appDb,
      });
      expect(isOk(accepted)).toBe(true);
    });

    it("FX4: preserves idempotent retry of pay_at_store order in createOrder and placeOrder after payment.payAtStoreEnabled is disabled", async () => {
      const admin = makeStaff("admin", []);
      const { productId } = await seedUnitAndProduct(ctx, admin);
      const unitSlug = "km60" as const;
      const unitQuery = await ctx.migratorPool.query<{ id: string }>(
        `SELECT id FROM "unit" WHERE "slug" = $1 LIMIT 1`,
        [unitSlug],
      );
      const unitId = unitQuery.rows[0]!.id;
      await ctx.migratorPool.query(
        `INSERT INTO "unit_profile" ("unit_id", "address_line", "neighborhood", "city", "state", "cep", "phone", "whatsapp")
         VALUES ($1, 'Rod. Norberto Brunato, 123', 'KM 60', 'Tubarão', 'SC', '88708-000', '(48) 3622-0001', '5548999990001')
         ON CONFLICT ("unit_id") DO NOTHING`,
        [unitId],
      );
      await setSetting(admin, "checkout.enabled", true, {
        unitId,
        db: ctx.appDb,
      });
      await applyStock(ctx.appDb, {
        unitId,
        productId,
        newOnHand: 10,
        reason: "MANUAL_EDIT",
        actorId: admin.id,
      });

      const idempotencyKey = randomUUID();
      const placeInput = {
        unitSlug,
        fulfillmentType: "pickup" as const,
        paymentMode: "pay_at_store" as const,
        contact: {
          name: "Cliente Idempotente FX4",
          email: "fx4-idem@example.test",
          phone: "(48) 99999-1234",
        },
        items: [{ productId, qty: 1 }],
        acceptTerms: true as const,
        idempotencyKey,
      };

      const initial = await placeOrder(placeInput, {
        db: ctx.appDb,
        actor: ANON_ACTOR,
      });
      expect(isOk(initial)).toBe(true);
      if (!isOk(initial)) return;

      // Disable pay_at_store after the order has already committed
      const disabled = await setSetting(
        admin,
        "payment.payAtStoreEnabled",
        false,
        { db: ctx.appDb },
      );
      expect(isOk(disabled)).toBe(true);

      // Retrying placeOrder with the same idempotencyKey must return the existing order
      const retriedPlace = await placeOrder(placeInput, {
        db: ctx.appDb,
        actor: ANON_ACTOR,
      });
      expect(isOk(retriedPlace)).toBe(true);
      if (isOk(retriedPlace)) {
        expect(retriedPlace.value.orderId).toBe(initial.value.orderId);
      }

      // Retrying createOrder directly with the same idempotencyKey must also return the existing order
      const retriedCreate = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: placeInput.contact,
          items: [{ productId, quantity: 1 }],
          idempotencyKey,
        },
        { db: ctx.appDb },
      );
      expect(isOk(retriedCreate)).toBe(true);
      if (isOk(retriedCreate)) {
        expect(retriedCreate.value.id).toBe(initial.value.orderId);
      }

      // A brand-new idempotencyKey while disabled must still be rejected
      const freshAttempt = await placeOrder(
        {
          ...placeInput,
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: ANON_ACTOR },
      );
      expect(isErr(freshAttempt) && freshAttempt.error.code).toBe(
        "PaymentMethodUnavailable",
      );
    });
  },
);
