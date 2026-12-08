import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isErr, isOk } from "@/lib/result";
import type { Clock } from "@/lib/time";

function fixedClock(date: Date): Clock {
  return { now: () => date };
}
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import type { StaffActor } from "@/modules/identity/dto";
import {
  ANON_ACTOR,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { applyStock, saveStockReview } from "@/modules/inventory/commands";
import { hasUnitStockReview } from "@/modules/inventory/queries";
import { job } from "@/modules/jobs/schema";
import {
  cancelOrder,
  confirmOrder,
  createOrder,
  markPaid,
  reviseOrder,
} from "@/modules/orders/commands";
import { SYSTEM_ACTOR } from "@/modules/orders/policies";
import {
  getAdminOrderUnitCounters,
  getStaffOrderDetail,
  listStaffOrders,
} from "@/modules/orders/queries";
import { order } from "@/modules/orders/schema";
import { replaceUnitHours, setSetting } from "@/modules/settings/commands";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaff(
  role: "attendant" | "pharmacist" | "manager" | "admin",
  unitIds: string[],
  name = `Staff ${role}`,
  id = randomUUID(),
): StaffActor {
  return {
    realm: "staff",
    id,
    name,
    email: `${role}-${id.slice(0, 6)}@santaluzia.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

async function insertStaffUser(ctx: IntegrationDbContext, actor: StaffActor) {
  await ctx.migratorPool.query(
    `INSERT INTO "staff_user" ("id", "name", "email", "email_verified", "role", "active", "two_factor_enabled")
     VALUES ($1, $2, $3, true, $4, true, true)
     ON CONFLICT ("id") DO NOTHING`,
    [actor.id, actor.name, actor.email, actor.role],
  );
}

async function seedUnitAndProduct(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  options?: {
    slug?: string;
    onHand?: number;
    ean?: string;
    hours?: Array<{ weekday: number; opens: string; closes: string }>;
  },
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

  if (options?.hours) {
    const hRes = await replaceUnitHours(
      admin,
      { unitId: unitRow.id, intervals: options.hours },
      { db: ctx.appDb },
    );
    if (isErr(hRes)) throw new Error(hRes.error.message);
  }

  const catRes = await createCategory(
    admin,
    {
      name: `Higiene ${randomUUID().slice(0, 6)}`,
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
      name: "Sabonete Líquido 250ml",
      description:
        "Sabonete líquido suave para higiene diária com pH neutro e hidratação.",
      categoryId: catRes.value.id,
      ean: options?.ean ?? "7891000100103",
      maxPerCart: 10,
    },
    { db: ctx.appDb },
  );
  if (isErr(prodRes)) throw new Error(prodRes.error.message);

  const priceRes = await updateProductPrice(
    admin,
    { productId: prodRes.value.id, priceCents: 1990 },
    { db: ctx.appDb },
  );
  if (isErr(priceRes)) throw new Error(priceRes.error.message);

  await ctx.migratorPool.query(
    `INSERT INTO "product_image" ("product_id", "storage_key", "alt", "width", "height")
     VALUES ($1, $2, 'Foto de teste', 640, 640)`,
    [prodRes.value.id, `test/${prodRes.value.id}`],
  );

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
  "F3a-04 Admin orders panel (integration)",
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

    it("AC-2 & AC-10: attendant on unit A receives NotFound (404) for unit B order, unit selector ignores unauthorized unit, and list DTO never exposes PII", async () => {
      const admin = makeStaff("admin", []);
      const unitA = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-a",
        ean: "7891000100103",
      });
      const unitB = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-b",
        ean: "7890001112221",
      });

      const createdB = await createOrder(
        ANON_ACTOR,
        {
          unitId: unitB.unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Carlos Eduardo Silva",
            email: "carlos.privado@example.test",
            phone: "(48) 99988-7766",
          },
          items: [{ productId: unitB.productId, quantity: 2 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb },
      );
      expect(isOk(createdB)).toBe(true);
      if (isErr(createdB)) return;

      const createdA = await createOrder(
        ANON_ACTOR,
        {
          unitId: unitA.unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Mariana Souza",
            email: "mariana.privado@example.test",
            phone: "(48) 98877-6655",
          },
          items: [{ productId: unitA.productId, quantity: 1 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb },
      );
      expect(isOk(createdA)).toBe(true);
      if (isErr(createdA)) return;

      const attendantA = makeStaff("attendant", [unitA.unitId], "Atendente A");

      // AC-2: opening unit B order returns NotFound (404, never Forbidden 403)
      const crossDetail = await getStaffOrderDetail(
        attendantA,
        createdB.value.number,
        { db: ctx.appDb },
      );
      expect(isErr(crossDetail)).toBe(true);
      if (isErr(crossDetail)) {
        expect(crossDetail.error.code).toBe("NotFound");
      }

      // AC-2: listing unit B directly returns NotFound
      const crossList = await listStaffOrders(
        attendantA,
        { unitId: unitB.unitId, tab: "pending" },
        { db: ctx.appDb },
      );
      expect(isErr(crossList)).toBe(true);
      if (isErr(crossList)) {
        expect(crossList.error.code).toBe("NotFound");
      }

      // AC-2: unit selector ignores forged cookie for unit B and falls back to unit A
      const unitState = await resolveActiveAdminUnit(attendantA, {
        cookieValue: unitB.unitId,
        db: ctx.appDb,
      });
      expect(unitState.activeUnitId).toBe(unitA.unitId);

      // AC-10: list DTO exposes ONLY first name, NEVER email or phone
      const listA = await listStaffOrders(
        attendantA,
        { unitId: unitA.unitId, tab: "pending", query: "988776655" },
        { db: ctx.appDb },
      );
      expect(isOk(listA)).toBe(true);
      if (isOk(listA)) {
        expect(listA.value.items).toHaveLength(1);
        const card = listA.value.items[0]!;
        expect(card.customerFirstName).toBe("Mariana");
        const serialized = JSON.stringify(card);
        expect(serialized).not.toContain("mariana.privado@example.test");
        expect(serialized).not.toContain("98877");
        expect(serialized).not.toContain("Souza");
      }

      // AC-10: detail DTO exposes contact ONLY to authorized unit attendant
      const detailA = await getStaffOrderDetail(
        attendantA,
        createdA.value.number,
        { db: ctx.appDb },
      );
      expect(isOk(detailA)).toBe(true);
      if (isOk(detailA)) {
        expect(detailA.value.contact.email).toBe("mariana.privado@example.test");
        expect(detailA.value.contact.whatsappNumber).toBe("5548988776655");
      }

      // Dashboard counters filter out unauthorized unit B
      const counters = await getAdminOrderUnitCounters(
        attendantA,
        [unitA.unitId, unitB.unitId],
        { db: ctx.appDb },
      );
      expect(counters).toEqual([
        { unitId: unitA.unitId, pendingCount: 1, preparingCount: 0 },
      ]);
    });

    it("AC-3 & AC-9: revision rejects qty increase, records timeline diff + order.adjusted email on reduction, and picking list shows current quantities", async () => {
      const admin = makeStaff("admin", [], "Admin Teste");
      await insertStaffUser(ctx, admin);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-rev",
        ean: "7890001112221",
      });

      const created = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "João Pereira",
            email: "joao@example.test",
            phone: "(48) 99123-4567",
          },
          items: [{ productId, quantity: 3 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb },
      );
      expect(isOk(created)).toBe(true);
      if (isErr(created)) return;
      const itemId = created.value.items[0]!.id;

      // AC-3: increasing quantity is rejected
      const incRes = await reviseOrder(
        admin,
        {
          orderId: created.value.id,
          expectedRevision: 0,
          expectedStatus: "PENDING_CONFIRMATION",
          reasonCode: "out_of_stock",
          adjustments: [{ itemId, newQuantity: 4 }],
        },
        { db: ctx.appDb },
      );
      expect(isErr(incRes)).toBe(true);
      if (isErr(incRes)) {
        expect(incRes.error.code).toBe("ValidationError");
      }

      // AC-3: reducing quantity succeeds, records revision, and enqueues order.adjusted
      const decRes = await reviseOrder(
        admin,
        {
          orderId: created.value.id,
          expectedRevision: 0,
          expectedStatus: "PENDING_CONFIRMATION",
          reasonCode: "out_of_stock",
          note: "Restam 2 unidades",
          adjustments: [{ itemId, newQuantity: 2 }],
        },
        { db: ctx.appDb },
      );
      expect(isOk(decRes)).toBe(true);

      const detail = await getStaffOrderDetail(admin, created.value.number, {
        db: ctx.appDb,
      });
      expect(isOk(detail)).toBe(true);
      if (isOk(detail)) {
        expect(detail.value.revision).toBe(1);
        expect(detail.value.revisions).toHaveLength(1);
        expect(detail.value.revisions[0]!.actorName).toBe("Admin Teste");
        expect(detail.value.revisions[0]!.itemDiffs).toEqual([
          expect.objectContaining({
            itemId,
            qtyBefore: 3,
            qtyAfter: 2,
          }),
        ]);
        // AC-9: picking list data reflects current reduced quantity & EAN
        expect(detail.value.items[0]!.quantity).toBe(2);
        expect(detail.value.items[0]!.originalQuantity).toBe(3);
        expect(detail.value.items[0]!.eanSnapshot).toBe("7890001112221");
      }

      const allEmailJobs = await ctx.appDb
        .select()
        .from(job)
        .where(eq(job.name, "notifications.send_email"));
      const adjustedJobs = allEmailJobs.filter(
        (j) =>
          j.data.template === "order.adjusted" &&
          j.data.orderId === created.value.id,
      );
      expect(adjustedJobs).toHaveLength(1);
    });

    it("AC-4: concurrent edits return conflict message naming who modified the order and write nothing", async () => {
      const admin = makeStaff("admin", [], "Admin Base");
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-conflict",
      });
      const staffOne = makeStaff("attendant", [unitId], "Ana Paula");
      const staffTwo = makeStaff("attendant", [unitId], "Bruno Costa");
      await insertStaffUser(ctx, staffOne);
      await insertStaffUser(ctx, staffTwo);

      const created = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Concorrência",
            email: "conc@example.test",
            phone: "(48) 99111-2222",
          },
          items: [{ productId, quantity: 2 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb },
      );
      expect(isOk(created)).toBe(true);
      if (isErr(created)) return;

      // Staff 1 confirms the order first
      const first = await confirmOrder(staffOne, created.value.id, {
        db: ctx.appDb,
        expectedStatus: "PENDING_CONFIRMATION",
        expectedRevision: 0,
      });
      expect(isOk(first)).toBe(true);

      // Staff 2 attempts to confirm with stale status/revision
      const second = await confirmOrder(staffTwo, created.value.id, {
        db: ctx.appDb,
        expectedStatus: "PENDING_CONFIRMATION",
        expectedRevision: 0,
      });
      expect(isErr(second)).toBe(true);
      if (isErr(second)) {
        expect(second.error.code).toBe("StaleTransition");
        expect(second.error.message).toBe(
          "Pedido alterado por Ana Paula; recarregue",
        );
      }

      // Ensure order status stayed CONFIRMED_PAY_AT_STORE with revision 0
      const [row] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, created.value.id));
      expect(row?.status).toBe("CONFIRMED_PAY_AT_STORE");
      expect(row?.revision).toBe(0);
    });

    it("AC-5: SLA badge uses unit business minutes (19:50 order in unit closing at 20:00 does not breach before opening + SLA)", async () => {
      const admin = makeStaff("admin", []);
      const hours = [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
        { weekday, opens: "08:00", closes: "12:00" },
        { weekday, opens: "13:30", closes: "20:00" },
      ]);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-sla",
        hours,
      });

      await setSetting(admin, "orders.confirmSlaMinutes", 30, {
        unitId,
        db: ctx.appDb,
      });

      // Created Monday 2026-12-07 at 19:50 BRT (10 min before 20:00 close)
      const createdAtClock = fixedClock(new Date("2026-12-07T19:50:00-03:00"));
      const created = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente SLA",
            email: "sla@example.test",
            phone: "(48) 99222-3333",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: createdAtClock },
      );
      expect(isOk(created)).toBe(true);
      if (isErr(created)) return;

      // Tuesday 2026-12-08 at 08:15 BRT -> 10 + 15 = 25 business min (< 30, NOT breached)
      const listAt0815 = await listStaffOrders(
        admin,
        { unitId, tab: "pending" },
        { db: ctx.appDb, clock: fixedClock(new Date("2026-12-08T08:15:00-03:00")) },
      );
      expect(isOk(listAt0815)).toBe(true);
      if (isOk(listAt0815)) {
        const card = listAt0815.value.items[0]!;
        expect(card.sla.businessMinutes).toBe(25);
        expect(card.sla.level).not.toBe("breached");
      }

      // Tuesday 2026-12-08 at 08:20 BRT -> 10 + 20 = 30 business min (breached!)
      const listAt0820 = await listStaffOrders(
        admin,
        { unitId, tab: "pending" },
        { db: ctx.appDb, clock: fixedClock(new Date("2026-12-08T08:20:00-03:00")) },
      );
      expect(isOk(listAt0820)).toBe(true);
      if (isOk(listAt0820)) {
        const card = listAt0820.value.items[0]!;
        expect(card.sla.businessMinutes).toBe(30);
        expect(card.sla.level).toBe("breached");
      }
    });

    it("AC-6: cancelling a paid order is denied for attendant and allowed for manager", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-paid-cancel",
      });
      const attendant = makeStaff("attendant", [unitId], "Atendente");
      const manager = makeStaff("manager", [unitId], "Gerente");

      const created = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Pago",
            email: "pago@example.test",
            phone: "(48) 99333-4444",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb },
      );
      expect(isOk(created)).toBe(true);
      if (isErr(created)) return;

      // Transition to AWAITING_PAYMENT -> PAID via DB setup + markPaid
      await ctx.migratorPool.query(
        `UPDATE "order" SET "payment_mode" = 'online', "status" = 'AWAITING_PAYMENT' WHERE "id" = $1`,
        [created.value.id],
      );
      const paidRes = await markPaid(SYSTEM_ACTOR, created.value.id, {
        db: ctx.appDb,
      });
      expect(isOk(paidRes)).toBe(true);

      // Attendant sees canCancel = false and cancelOrder returns Forbidden
      const attDetail = await getStaffOrderDetail(
        attendant,
        created.value.number,
        { db: ctx.appDb },
      );
      expect(isOk(attDetail)).toBe(true);
      if (isOk(attDetail)) {
        expect(attDetail.value.allowedActions.canCancel).toBe(false);
      }

      const attCancel = await cancelOrder(
        attendant,
        {
          orderId: created.value.id,
          reasonCode: "customer_request",
          expectedStatus: "PAID",
          expectedRevision: 0,
        },
        { db: ctx.appDb },
      );
      expect(isErr(attCancel)).toBe(true);
      if (isErr(attCancel)) {
        expect(attCancel.error.code).toBe("Forbidden");
      }

      // Manager sees canCancel = true and succeeds
      const mgrDetail = await getStaffOrderDetail(
        manager,
        created.value.number,
        { db: ctx.appDb },
      );
      expect(isOk(mgrDetail)).toBe(true);
      if (isOk(mgrDetail)) {
        expect(mgrDetail.value.allowedActions.canCancel).toBe(true);
      }

      const mgrCancel = await cancelOrder(
        manager,
        {
          orderId: created.value.id,
          reasonCode: "customer_request",
          expectedStatus: "PAID",
          expectedRevision: 0,
        },
        { db: ctx.appDb },
      );
      expect(isOk(mgrCancel)).toBe(true);
      if (isOk(mgrCancel)) {
        expect(mgrCancel.value.status).toBe("CANCELLED");
      }
    });

    it("AC-7: insufficient stock on confirmation lists missing items and leaves order unchanged", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        slug: "unit-stock-short",
        onHand: 5,
      });

      const created = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Falta",
            email: "falta@example.test",
            phone: "(48) 99444-5555",
          },
          items: [{ productId, quantity: 4 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb },
      );
      expect(isOk(created)).toBe(true);
      if (isErr(created)) return;

      // Reduce on_hand to 1 before confirmation
      await applyStock(ctx.appDb, {
        unitId,
        productId,
        newOnHand: 1,
        reason: "MANUAL_EDIT",
        actorId: admin.id,
      });

      const confirmRes = await confirmOrder(admin, created.value.id, {
        db: ctx.appDb,
        expectedStatus: "PENDING_CONFIRMATION",
        expectedRevision: 0,
      });
      expect(isErr(confirmRes)).toBe(true);
      if (isErr(confirmRes)) {
        expect(confirmRes.error.code).toBe("InsufficientStock");
        expect(confirmRes.error.insufficientItems).toEqual([
          expect.objectContaining({
            productId,
            requested: 4,
            available: 1,
          }),
        ]);
      }

      // Order remains unchanged in PENDING_CONFIRMATION
      const [row] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, created.value.id));
      expect(row?.status).toBe("PENDING_CONFIRMATION");
      expect(row?.confirmedAt).toBeNull();
    });

    it("F3a-04 checkout.enabled readiness guard blocks activation without hours/stock review and allows once ready", async () => {
      const admin = makeStaff("admin", [], "Admin Readiness");
      await insertStaffUser(ctx, admin);
      const unitRow = await makeUnitWithProfile(ctx, { slug: "unit-ready" });
      const manager = makeStaff("manager", [unitRow.id], "Gerente Ready");
      await insertStaffUser(ctx, manager);

      const probes = {
        hasUnitStockReview: (uid: string) =>
          hasUnitStockReview(uid, { db: ctx.appDb }),
      };

      // Blocked: no hours and no stock review yet
      const blocked = await setSetting(manager, "checkout.enabled", true, {
        unitId: unitRow.id,
        db: ctx.appDb,
        checkoutReadinessProbes: probes,
      });
      expect(isErr(blocked)).toBe(true);
      if (isErr(blocked)) {
        expect(blocked.error.code).toBe("VALIDATION_ERROR");
        expect(blocked.error.message).toContain("revisão de estoque");
      }

      // Add hours + 1 stock review
      await replaceUnitHours(
        admin,
        {
          unitId: unitRow.id,
          intervals: [{ weekday: 1, opens: "08:00", closes: "18:00" }],
        },
        { db: ctx.appDb },
      );

      const catRes = await createCategory(
        admin,
        { name: "Perfumaria Ready", sellable: true, requiresReview: false },
        { db: ctx.appDb },
      );
      if (isErr(catRes)) throw new Error(catRes.error.message);
      const prodRes = await createProduct(
        admin,
        { name: "Creme Hidratante", categoryId: catRes.value.id, maxPerCart: 5 },
        { db: ctx.appDb },
      );
      if (isErr(prodRes)) throw new Error(prodRes.error.message);

      const revRes = await saveStockReview(
        manager,
        {
          unitId: unitRow.id,
          changes: [
            {
              productId: prodRes.value.id,
              newOnHand: 5,
              loadedVersion: 0,
            },
          ],
        },
        { db: ctx.appDb },
      );
      expect(isOk(revRes)).toBe(true);

      // Now checkout.enabled succeeds
      const allowed = await setSetting(manager, "checkout.enabled", true, {
        unitId: unitRow.id,
        db: ctx.appDb,
        checkoutReadinessProbes: probes,
      });
      expect(isOk(allowed)).toBe(true);
    });
  },
);
