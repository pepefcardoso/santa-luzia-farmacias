import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  registerLifecycleJobs,
  wireOrderEmailHandler,
} from "@/app/_composition/jobs";
import { auditLog, domainEvent, rateLimit } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { isOk } from "@/lib/result";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { importBatch, importRow, productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { applyStock, reserve } from "@/modules/inventory/commands";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import { stockLevel, stockMovement, stockReservation } from "@/modules/inventory/schema";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import {
  completeOrder,
  confirmOrder,
  createOrder,
  markReady,
  mintAccessToken,
  recordStorePayment,
  runExpirePendingOrdersJob,
  runExpireReservationsJob,
  runPickupHoldJob,
  runPurgeExpiredInvoiceCpfs,
  runSlaAlertsJob,
  startPreparing,
} from "@/modules/orders/commands";
import { getCheckoutPageData } from "@/modules/orders/queries";
import { order, orderAccessToken } from "@/modules/orders/schema";
import { replaceUnitHours, setSetting } from "@/modules/settings/commands";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_ENCRYPTION_KEY = randomBytes(32);

function makeFixedClock(iso: string) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set(nextIso: string) {
      current = new Date(nextIso);
    },
  };
}

function makeStaff(
  role: "attendant" | "manager" | "admin",
  unitIds: string[],
): StaffActor {
  return {
    realm: "staff",
    id: `staff-${role}-${randomUUID().slice(0, 8)}`,
    name: `Test ${role}`,
    email: `${role}-${randomUUID().slice(0, 6)}@example.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

function makeSyntheticCpf(base9: string): string {
  let s1 = 0;
  for (let i = 0; i < 9; i++) s1 += Number(base9[i]) * (10 - i);
  const d1 = (s1 * 10) % 11 === 10 ? 0 : (s1 * 10) % 11;
  let s2 = 0;
  for (let i = 0; i < 9; i++) s2 += Number(base9[i]) * (11 - i);
  s2 += d1 * 2;
  const d2 = (s2 * 10) % 11 === 10 ? 0 : (s2 * 10) % 11;
  return `${base9}${d1}${d2}`;
}

async function seedUnitAndProduct(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  options?: { onHand?: number; slug?: string },
) {
  const slug = options?.slug ?? `unit-${randomUUID().slice(0, 8)}`;
  const unitRow = await makeUnitWithProfile(ctx, { slug });

  // Mon-Sat 08:00-12:00 & 13:30-20:00 (America/Sao_Paulo)
  const intervals = [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
    { weekday, opens: "08:00", closes: "12:00" },
    { weekday, opens: "13:30", closes: "20:00" },
  ]);
  const hrRes = await replaceUnitHours(
    admin,
    { unitId: unitRow.id, intervals },
    { db: ctx.appDb },
  );
  if (!isOk(hrRes)) throw new Error(hrRes.error.message);

  const catRes = await createCategory(
    admin,
    {
      name: `Higiene ${slug}`,
      sellable: true,
      requiresReview: false,
      published: true,
      sort: 1,
    },
    { db: ctx.appDb },
  );
  if (!isOk(catRes)) throw new Error(catRes.error.message);

  const prodRes = await createProduct(
    admin,
    {
      name: `Shampoo Hidratante Suave 300ml ${slug}`,
      description:
        "Shampoo hidratante dermatologicamente testado para uso diario e limpeza delicada.",
      categoryId: catRes.value.id,
      maxPerCart: 10,
    },
    { db: ctx.appDb },
  );
  if (!isOk(prodRes)) throw new Error(prodRes.error.message);

  const priceRes = await updateProductPrice(
    admin,
    { productId: prodRes.value.id, priceCents: 2990 },
    { db: ctx.appDb },
  );
  if (!isOk(priceRes)) throw new Error(priceRes.error.message);

  const storageHash = randomBytes(32).toString("hex");
  const storageKey = `${storageHash.slice(0, 2)}/${storageHash}`;
  await ctx.appDb.insert(productImage).values({
    productId: prodRes.value.id,
    storageKey,
    width: 640,
    height: 640,
    alt: "Shampoo",
    sort: 0,
    isPrimary: true,
  });

  const pubRes = await publishProduct(
    admin,
    { productId: prodRes.value.id },
    { db: ctx.appDb },
  );
  if (!isOk(pubRes)) throw new Error(pubRes.error.message);

  const onHand = options?.onHand ?? 10;
  const stockRes = await applyStock(ctx.appDb, {
    unitId: unitRow.id,
    productId: prodRes.value.id,
    newOnHand: onHand,
    reason: "MANUAL_EDIT",
    actorId: admin.id,
  });
  if (!isOk(stockRes)) throw new Error(stockRes.error.message);

  await ctx.migratorPool.query(
    `DELETE FROM "app_setting" WHERE "key" = 'store.enabled' AND "scope" = 'global'`,
  );
  await ctx.migratorPool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version", "updated_by")
     VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1, 'test-seed')`,
  );
  await setSetting(admin, "checkout.enabled", true, {
    unitId: unitRow.id,
    db: ctx.appDb,
    checkoutReadinessProbes: {
      hasUnitStockReview: async () => true,
    },
  });

  return { unitId: unitRow.id, productId: prodRes.value.id, storageKey };
}

describe.skipIf(!hasDatabase)(
  "F3a-06: Order lifecycle, privacy, and maintenance jobs (integration)",
  () => {
    let ctx: IntegrationDbContext;
    let tempUploadsDir: string;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      tempUploadsDir = await mkdtemp(join(tmpdir(), "sl-f3a06-uploads-"));
    });

    afterAll(async () => {
      await rm(tempUploadsDir, { recursive: true, force: true });
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    it("AC-1: orders.expire_pending expires orders past business-minute limit (with lunch & day rollover) and keeps orders within limit", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const manager = makeStaff("manager", [unitId]);
      await setSetting(manager, "orders.pendingExpiryHours", 12, {
        db: ctx.appDb,
      });

      const queue = createJobQueue();
      const transport = new MemoryTransport();
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        sendEmailDeps: { transport, from: "loja@santaluzia.test" },
      });
      registerLifecycleJobs(queue, { db: ctx.appDb, uploadsDir: tempUploadsDir });

      // Order A: created Mon 2026-12-07 11:30 BRT (14:30 UTC).
      // 12 business hours = 720 min -> Mon 11:30-12:00 (30) + 13:30-20:00 (390) = 420
      // + Tue 08:00-12:00 (240) = 660 + Tue 13:30-14:30 (60) = 720 min at Tue 14:30 BRT (17:30 UTC).
      const clockA = makeFixedClock("2026-12-07T14:30:00.000Z");
      const orderA = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Expirado",
            email: "expirado@example.test",
            phone: "(48) 99999-1111",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac1-a-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockA, jobQueue: queue },
      );
      expect(isOk(orderA)).toBe(true);
      if (!isOk(orderA)) return;

      // Order B: created Tue 2026-12-08 09:00 BRT (12:00 UTC) -> at Tue 14:30 BRT only 240 min elapsed (< 720)
      const clockB = makeFixedClock("2026-12-08T12:00:00.000Z");
      const orderB = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Recente",
            email: "recente@example.test",
            phone: "(48) 99999-2222",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac1-b-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockB, jobQueue: queue },
      );
      expect(isOk(orderB)).toBe(true);
      if (!isOk(orderB)) return;

      // At Tue 14:29 BRT (719 business min for A): neither expires
      const clockBefore = makeFixedClock("2026-12-08T17:29:00.000Z");
      const resBefore = await runExpirePendingOrdersJob({
        db: ctx.appDb,
        clock: clockBefore,
        jobQueue: queue,
      });
      expect(resBefore.expired).toBe(0);

      // At Tue 14:30 BRT (720 business min for A, 240 for B): A expires, B stays PENDING_CONFIRMATION
      const clockAt = makeFixedClock("2026-12-08T17:30:00.000Z");
      const resAt = await runExpirePendingOrdersJob({
        db: ctx.appDb,
        clock: clockAt,
        jobQueue: queue,
      });
      expect(resAt.expired).toBe(1);

      const [rowA] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, orderA.value.id));
      const [rowB] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, orderB.value.id));
      expect(rowA?.status).toBe("EXPIRED");
      expect(rowB?.status).toBe("PENDING_CONFIRMATION");

      const expiredEvents = await ctx.appDb
        .select()
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.aggregateId, orderA.value.id),
            eq(domainEvent.eventType, "order.expired"),
          ),
        );
      expect(expiredEvents).toHaveLength(1);
    });

    it("AC-2: orders.expire_reservations releases expired reservations, restores available stock, sends email, and is idempotent", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        onHand: 5,
      });
      const staff = makeStaff("attendant", [unitId]);
      const clock = makeFixedClock("2026-12-07T13:00:00.000Z"); // Mon 10:00 BRT
      const queue = createJobQueue({ clock });
      const transport = new MemoryTransport();
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        sendEmailDeps: { transport, from: "loja@santaluzia.test" },
      });
      const created = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Reserva",
            email: "reserva@example.test",
            phone: "(48) 99999-3333",
          },
          items: [{ productId, quantity: 3 }],
          idempotencyKey: `ac2-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(created)).toBe(true);
      if (!isOk(created)) return;

      const confirmed = await confirmOrder(staff, created.value.id, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(isOk(confirmed)).toBe(true);
      if (!isOk(confirmed)) return;

      // Also create an orphan expired reservation to verify inventory.expireReservations safety net
      await reserve(ctx.appDb, {
        unitId,
        referenceType: "orphan_test",
        referenceId: randomUUID(),
        lines: [{ productId, qty: 1 }],
        expiresAt: new Date("2026-12-07T14:00:00.000Z"),
        now: clock.now(),
      });

      const availDuring = await getAvailabilityMap(unitId, [productId], {
        db: ctx.appDb,
        clock,
      });
      // onHand=5, reserved=3+1=4 -> available=1 (low)
      expect(availDuring[productId]).toBe("low");

      // Advance past pickupHoldHours (48h)
      clock.set("2026-12-10T14:00:00.000Z");

      const firstRun = await runExpireReservationsJob({
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(firstRun.expired).toBe(1);
      expect(firstRun.safetyNetReleased).toBe(1);

      const [updatedOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, created.value.id));
      expect(updatedOrder?.status).toBe("EXPIRED");

      const activeReservations = await ctx.appDb
        .select()
        .from(stockReservation)
        .where(eq(stockReservation.status, "active"));
      expect(activeReservations).toHaveLength(0);

      const availAfter = await getAvailabilityMap(unitId, [productId], {
        db: ctx.appDb,
        clock,
      });
      // onHand=5, reserved=0 -> available=5 (available)
      expect(availAfter[productId]).toBe("available");

      // Process email jobs and verify `order.reservation_expired` email was sent
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });
      expect(
        transport.sent.some(
          (m) =>
            m.to === "reserva@example.test" &&
            m.subject.includes("Reserva do pedido") &&
            m.subject.includes("expirada"),
        ),
      ).toBe(true);

      // Re-run is idempotent
      const secondRun = await runExpireReservationsJob({
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(secondRun.expired).toBe(0);
      expect(secondRun.safetyNetReleased).toBe(0);
    });

    it("AC-3: orders.sla_alerts sends exactly one order.sla_breach email to unit manager and does not repeat", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const manager = makeStaff("manager", [unitId]);

      await setSetting(manager, "orders.confirmationSlaMinutes", 30, {
        unitId,
        db: ctx.appDb,
      });
      await setSetting(manager, "orders.notifyEmails", ["gerente@santaluzia.test"], {
        unitId,
        db: ctx.appDb,
      });

      // Created Mon 10:00 BRT
      const clock = makeFixedClock("2026-12-07T13:00:00.000Z");
      const queue = createJobQueue({ clock });
      const transport = new MemoryTransport();
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        sendEmailDeps: { transport, from: "loja@santaluzia.test" },
      });

      const created = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente SLA",
            email: "sla@example.test",
            phone: "(48) 99999-4444",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac3-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(created)).toBe(true);
      if (!isOk(created)) return;

      // Advance 35 business min -> Mon 10:35 BRT
      clock.set("2026-12-07T13:35:00.000Z");

      const first = await runSlaAlertsJob({
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(first.alerted).toBe(1);

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });
      const slaEmails1 = transport.sent.filter(
        (m) =>
          m.to === "gerente@santaluzia.test" &&
          m.subject.includes("Alerta de SLA"),
      );
      expect(slaEmails1).toHaveLength(1);
      // No product name in email
      expect(slaEmails1[0]!.text).not.toContain("Shampoo");

      // Re-run at Mon 10:45 BRT -> 0 new alerts
      clock.set("2026-12-07T13:45:00.000Z");
      const second = await runSlaAlertsJob({
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(second.alerted).toBe(0);

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });
      const slaEmails2 = transport.sent.filter(
        (m) =>
          m.to === "gerente@santaluzia.test" &&
          m.subject.includes("Alerta de SLA"),
      );
      expect(slaEmails2).toHaveLength(1);
    });

    it("AC-4: orders.pickup_hold cancels unpaid READY as no_show with stock return, and only alerts manager once for paid READY", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin, {
        onHand: 10,
      });
      const manager = makeStaff("manager", [unitId]);
      const staff = makeStaff("attendant", [unitId]);

      await setSetting(manager, "orders.pickupHoldHours", 48, {
        unitId,
        db: ctx.appDb,
      });
      await setSetting(manager, "orders.notifyEmails", ["gerente@santaluzia.test"], {
        unitId,
        db: ctx.appDb,
      });

      const clock = makeFixedClock("2026-12-07T13:00:00.000Z");
      const queue = createJobQueue({ clock });
      const transport = new MemoryTransport();
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        sendEmailDeps: { transport, from: "loja@santaluzia.test" },
      });

      // 1. Unpaid pay_at_store order -> READY (qty 2 deducted from on_hand: 10 -> 8)
      const unpaid = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Nao Pago",
            email: "naopago@example.test",
            phone: "(48) 99999-5551",
          },
          items: [{ productId, quantity: 2 }],
          idempotencyKey: `ac4-unpaid-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      if (!isOk(unpaid)) throw new Error(unpaid.error.message);
      await confirmOrder(staff, unpaid.value.id, { db: ctx.appDb, clock, jobQueue: queue });
      await startPreparing(staff, unpaid.value.id, { db: ctx.appDb, clock, jobQueue: queue });
      await markReady(staff, unpaid.value.id, { db: ctx.appDb, clock, jobQueue: queue });

      // 2. Paid READY order (qty 3 deducted from on_hand: 8 -> 5, paid via store payment)
      const paid = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Pago",
            email: "pago@example.test",
            phone: "(48) 99999-5552",
          },
          items: [{ productId, quantity: 3 }],
          idempotencyKey: `ac4-paid-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      if (!isOk(paid)) throw new Error(paid.error.message);
      await confirmOrder(staff, paid.value.id, { db: ctx.appDb, clock, jobQueue: queue });
      await startPreparing(staff, paid.value.id, { db: ctx.appDb, clock, jobQueue: queue });
      await markReady(staff, paid.value.id, { db: ctx.appDb, clock, jobQueue: queue });
      const payRes = await recordStorePayment(
        staff,
        {
          orderId: paid.value.id,
          method: "pix",
          amountCents: paid.value.totalCents,
        },
        { db: ctx.appDb, clock },
      );
      expect(isOk(payRes)).toBe(true);

      const [levelBefore] = await ctx.appDb
        .select()
        .from(stockLevel)
        .where(
          and(eq(stockLevel.unitId, unitId), eq(stockLevel.productId, productId)),
        );
      expect(levelBefore?.onHand).toBe(5);

      // Advance 49 hours
      clock.set("2026-12-09T14:00:00.000Z");

      const firstRun = await runPickupHoldJob({
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(firstRun.cancelled).toBe(1);
      expect(firstRun.alerted).toBe(1);

      const [unpaidRow] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, unpaid.value.id));
      expect(unpaidRow?.status).toBe("CANCELLED");
      expect(unpaidRow?.cancelReason).toBe("no_show");

      const [paidRow] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, paid.value.id));
      expect(paidRow?.status).toBe("READY"); // NEVER auto-cancelled!

      // Stock returned for unpaid (+2 -> 7), NOT for paid
      const [levelAfter] = await ctx.appDb
        .select()
        .from(stockLevel)
        .where(
          and(eq(stockLevel.unitId, unitId), eq(stockLevel.productId, productId)),
        );
      expect(levelAfter?.onHand).toBe(7);

      const returnMovements = await ctx.appDb
        .select()
        .from(stockMovement)
        .where(
          and(
            eq(stockMovement.referenceId, unpaid.value.id),
            eq(stockMovement.reason, "ORDER_RETURNED"),
          ),
        );
      expect(returnMovements).toHaveLength(1);
      expect(returnMovements[0]?.delta).toBe(2);

      // Deliver emails and verify paid alert sent once
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });
      const paidAlerts1 = transport.sent.filter(
        (m) =>
          m.to === "gerente@santaluzia.test" &&
          m.subject.includes("pedido pago"),
      );
      expect(paidAlerts1).toHaveLength(1);

      // Re-run does not repeat alert or cancel
      const secondRun = await runPickupHoldJob({
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(secondRun.cancelled).toBe(0);
      expect(secondRun.alerted).toBe(0);
    });

    it("AC-5: privacy.purge_cpf clears only expired finalized/cancelled orders, records PII-free audit, and checkout reads privacy.cpfRetentionDays", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const staff = makeStaff("attendant", [unitId]);

      await setSetting(admin, "privacy.cpfRetentionDays", 15, {
        db: ctx.appDb,
      });

      // Verify checkout context reads dynamic privacy.cpfRetentionDays (Step 0.4c)
      const checkoutCtx = await getCheckoutPageData({
        db: ctx.appDb,
        headers: new Headers(),
      });
      expect(checkoutCtx.cpfRetentionDays).toBe(15);

      const oldCpf = makeSyntheticCpf("111222333");
      const recentCpf = makeSyntheticCpf("444555666");
      const openCpf = makeSyntheticCpf("777888999");

      // 1. Completed order 20 days ago -> MUST be purged
      const clockOld = makeFixedClock("2026-11-15T13:00:00.000Z");
      const oldOrder = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente CPF Antigo",
            email: "cpfantigo@example.test",
            phone: "(48) 99999-6661",
          },
          invoiceCpf: oldCpf,
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac5-old-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockOld, encryptionKey: TEST_ENCRYPTION_KEY },
      );
      if (!isOk(oldOrder)) throw new Error(oldOrder.error.message);
      await confirmOrder(staff, oldOrder.value.id, { db: ctx.appDb, clock: clockOld });
      await startPreparing(staff, oldOrder.value.id, { db: ctx.appDb, clock: clockOld });
      await markReady(staff, oldOrder.value.id, { db: ctx.appDb, clock: clockOld });
      await recordStorePayment(
        staff,
        {
          orderId: oldOrder.value.id,
          method: "cash",
          amountCents: oldOrder.value.totalCents,
        },
        { db: ctx.appDb, clock: clockOld },
      );
      await completeOrder(staff, oldOrder.value.id, { db: ctx.appDb, clock: clockOld });

      // 2. Completed order 5 days ago -> MUST stay
      const clockRecent = makeFixedClock("2026-12-01T13:00:00.000Z");
      const recentOrder = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente CPF Recente",
            email: "cpfrecente@example.test",
            phone: "(48) 99999-6662",
          },
          invoiceCpf: recentCpf,
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac5-recent-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockRecent, encryptionKey: TEST_ENCRYPTION_KEY },
      );
      if (!isOk(recentOrder)) throw new Error(recentOrder.error.message);
      await confirmOrder(staff, recentOrder.value.id, { db: ctx.appDb, clock: clockRecent });
      await startPreparing(staff, recentOrder.value.id, { db: ctx.appDb, clock: clockRecent });
      await markReady(staff, recentOrder.value.id, { db: ctx.appDb, clock: clockRecent });
      await recordStorePayment(
        staff,
        {
          orderId: recentOrder.value.id,
          method: "cash",
          amountCents: recentOrder.value.totalCents,
        },
        { db: ctx.appDb, clock: clockRecent },
      );
      await completeOrder(staff, recentOrder.value.id, { db: ctx.appDb, clock: clockRecent });

      // 3. Open order 20 days ago -> MUST stay (not finalized/cancelled)
      const openOrder = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente CPF Aberto",
            email: "cpfaberto@example.test",
            phone: "(48) 99999-6663",
          },
          invoiceCpf: openCpf,
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac5-open-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockOld, encryptionKey: TEST_ENCRYPTION_KEY },
      );
      if (!isOk(openOrder)) throw new Error(openOrder.error.message);

      const clockNow = makeFixedClock("2026-12-06T06:15:00.000Z");
      const purgeRes = await runPurgeExpiredInvoiceCpfs({
        db: ctx.appDb,
        clock: clockNow,
      });
      expect(purgeRes).toEqual({ purgedCount: 1, retentionDays: 15 });

      const [rOld] = await ctx.appDb
        .select({ cpf: order.invoiceCpfEnc })
        .from(order)
        .where(eq(order.id, oldOrder.value.id));
      const [rRecent] = await ctx.appDb
        .select({ cpf: order.invoiceCpfEnc })
        .from(order)
        .where(eq(order.id, recentOrder.value.id));
      const [rOpen] = await ctx.appDb
        .select({ cpf: order.invoiceCpfEnc })
        .from(order)
        .where(eq(order.id, openOrder.value.id));

      expect(rOld?.cpf).toBeNull();
      expect(rRecent?.cpf).not.toBeNull();
      expect(rOpen?.cpf).not.toBeNull();

      // Audit log contains count and ZERO CPF
      const audits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "privacy.purge_cpf"));
      expect(audits).toHaveLength(1);
      expect(audits[0]?.payload).toMatchObject({
        purgedCount: 1,
        retentionDays: 15,
      });
      const serializedAudit = JSON.stringify(audits);
      expect(serializedAudit).not.toContain(oldCpf);
      expect(serializedAudit).not.toContain(recentCpf);
    });

    it("AC-6: error on one order in a batch is isolated, logged without PII, and remaining orders still succeed", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const setExpRes = await setSetting(admin, "orders.pendingExpiryHours", 1, {
        db: ctx.appDb,
      });
      expect(isOk(setExpRes)).toBe(true);

      const clockCreate = makeFixedClock("2026-12-07T12:00:00.000Z"); // Mon 09:00 BRT
      const o1 = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Maria Sigilosa",
            email: "maria.sigilosa@example.test",
            phone: "(48) 99999-7771",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac6-1-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockCreate },
      );
      const o2 = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Joao Seguro",
            email: "joao.seguro@example.test",
            phone: "(48) 99999-7772",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac6-2-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockCreate },
      );
      if (!isOk(o1) || !isOk(o2)) throw new Error("seed failed");

      const logChunks: string[] = [];
      const testLogger = createLogger({
        destination: new Writable({
          write(chunk, _enc, cb) {
            logChunks.push(chunk.toString());
            cb();
          },
        }),
      });

      const clockRun = makeFixedClock("2026-12-07T14:00:00.000Z"); // Mon 11:00 BRT (2h > 1h)
      const res = await runExpirePendingOrdersJob({
        db: ctx.appDb,
        clock: clockRun,
        logger: testLogger,
        beforeProcessOrder: (orderId) => {
          if (orderId === o1.value.id) {
            throw new Error("Simulated transient DB glitch");
          }
        },
      });

      expect(res.failed).toBe(1);
      expect(res.expired).toBe(1);

      const [r1] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, o1.value.id));
      const [r2] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, o2.value.id));
      expect(r1?.status).toBe("PENDING_CONFIRMATION");
      expect(r2?.status).toBe("EXPIRED");

      const allLogs = logChunks.join("\n");
      expect(allLogs).not.toContain("Maria Sigilosa");
      expect(allLogs).not.toContain("maria.sigilosa@example.test");
      expect(allLogs).not.toContain("99999-7771");
    });

    it("AC-7: two concurrent runs of the same job never process the same order twice", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const manager = makeStaff("manager", [unitId]);
      const setSlaRes = await setSetting(manager, "orders.confirmationSlaMinutes", 15, {
        unitId,
        db: ctx.appDb,
      });
      expect(isOk(setSlaRes)).toBe(true);
      const setExpRes = await setSetting(admin, "orders.pendingExpiryHours", 1, {
        db: ctx.appDb,
      });
      expect(isOk(setExpRes)).toBe(true);

      const queue = createJobQueue();
      const clockCreate = makeFixedClock("2026-12-07T12:00:00.000Z"); // Mon 09:00 BRT
      const created = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Concorrencia",
            email: "concorrencia@example.test",
            phone: "(48) 99999-8888",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac7-${randomUUID()}`,
        },
        { db: ctx.appDb, clock: clockCreate, jobQueue: queue },
      );
      if (!isOk(created)) throw new Error(created.error.message);

      // 1. Concurrent SLA alerts at Mon 09:30 BRT (30m > 15m)
      const clockSla = makeFixedClock("2026-12-07T12:30:00.000Z");
      const [sla1, sla2] = await Promise.all([
        runSlaAlertsJob({ db: ctx.appDb, clock: clockSla, jobQueue: queue }),
        runSlaAlertsJob({ db: ctx.appDb, clock: clockSla, jobQueue: queue }),
      ]);
      expect(sla1.alerted + sla2.alerted).toBe(1);

      const slaEvents = await ctx.appDb
        .select()
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.aggregateId, created.value.id),
            eq(domainEvent.eventType, "order.sla_breached"),
          ),
        );
      expect(slaEvents).toHaveLength(1);

      // 2. Concurrent expire_pending at Mon 10:30 BRT (90m > 60m)
      const clockExp = makeFixedClock("2026-12-07T13:30:00.000Z");
      const [exp1, exp2] = await Promise.all([
        runExpirePendingOrdersJob({ db: ctx.appDb, clock: clockExp, jobQueue: queue }),
        runExpirePendingOrdersJob({ db: ctx.appDb, clock: clockExp, jobQueue: queue }),
      ]);
      expect(exp1.expired + exp2.expired).toBe(1);

      const expEvents = await ctx.appDb
        .select()
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.aggregateId, created.value.id),
            eq(domainEvent.eventType, "order.expired"),
          ),
        );
      expect(expEvents).toHaveLength(1);
    });

    it("AC-8 & PII scan: maintenance.cleanup removes expired tokens, old jobs, rate limits, import_rows, and old orphan media only; job payloads stay PII-free", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId, storageKey } = await seedUnitAndProduct(
        ctx,
        admin,
      );

      const now = new Date("2026-12-20T06:35:00.000Z"); // 03:35 BRT (past 03:30 dailyAt)
      const clock = makeFixedClock(now.toISOString());
      const queue = createJobQueue({ clock });
      wireOrderEmailHandler(queue, { db: ctx.appDb });
      registerLifecycleJobs(queue, {
        db: ctx.appDb,
        uploadsDir: tempUploadsDir,
        batchSize: 2,
      });

      // Seed an order to attach access tokens
      const created = await createOrder(
        { realm: "anon" },
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Limpeza",
            email: "limpeza@example.test",
            phone: "(48) 99999-9999",
          },
          items: [{ productId, quantity: 1 }],
          idempotencyKey: `ac8-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      if (!isOk(created)) throw new Error(created.error.message);

      // 1. Access tokens: one expired 40d ago (DELETE), one expired 5d ago (KEEP)
      const oldTokenClock = makeFixedClock("2026-11-01T12:00:00.000Z");
      await mintAccessToken(ctx.appDb, created.value.id, {
        scopes: ["view"],
        ttlMs: 1_000,
        label: "old-expired",
        clock: oldTokenClock,
      });
      const recentTokenClock = makeFixedClock("2026-12-15T12:00:00.000Z");
      await mintAccessToken(ctx.appDb, created.value.id, {
        scopes: ["view"],
        ttlMs: 1_000,
        label: "recent-expired",
        clock: recentTokenClock,
      });

      // 2. Old jobs (> 90d) vs recent done job (10d)
      const hundredDaysAgo = new Date(now.getTime() - 100 * 86_400_000);
      const tenDaysAgo = new Date(now.getTime() - 10 * 86_400_000);
      await ctx.appDb.insert(job).values([
        {
          name: "notifications.send_email",
          data: {},
          status: "done",
          runAt: hundredDaysAgo,
          finishedAt: hundredDaysAgo,
        },
        {
          name: "notifications.send_email",
          data: {},
          status: "done",
          runAt: tenDaysAgo,
          finishedAt: tenDaysAgo,
        },
      ]);

      // 3. Old rate_limit (> 24h) vs recent
      await ctx.appDb.insert(rateLimit).values([
        {
          key: "old-rl-key",
          windowStart: new Date(now.getTime() - 48 * 3_600_000),
          count: 3,
        },
        {
          key: "recent-rl-key",
          windowStart: new Date(now.getTime() - 2 * 3_600_000),
          count: 1,
        },
      ]);

      // 4. Old import_row (> 30d) vs recent import_row (5d)
      const [oldBatch] = await ctx.appDb
        .insert(importBatch)
        .values({
          fileHash: "hash-old",
          filename: "old.csv",
          status: "applied",
          createdAt: new Date(now.getTime() - 40 * 86_400_000),
        })
        .returning();
      const [recentBatch] = await ctx.appDb
        .insert(importBatch)
        .values({
          fileHash: "hash-recent",
          filename: "recent.csv",
          status: "applied",
          createdAt: new Date(now.getTime() - 5 * 86_400_000),
        })
        .returning();
      await ctx.appDb.insert(importRow).values([
        { batchId: oldBatch!.id, rowNo: 1, raw: {}, status: "ok" },
        { batchId: recentBatch!.id, rowNo: 1, raw: {}, status: "ok" },
      ]);

      // 5. Media files in tempUploadsDir:
      // - referenced + old -> KEEP
      // - orphan + old (10d) -> DELETE
      // - orphan + recent (2d) -> KEEP
      // - symlink -> NEVER follow/delete target
      const refDir = join(tempUploadsDir, storageKey.slice(0, 2));
      await mkdir(refDir, { recursive: true });
      const refFile = join(tempUploadsDir, `${storageKey}-320.webp`);
      await writeFile(refFile, Buffer.from("ref-webp"));
      const tenDaysAgoSec = (now.getTime() - 10 * 86_400_000) / 1_000;
      const twoDaysAgoSec = (now.getTime() - 2 * 86_400_000) / 1_000;
      await utimes(refFile, tenDaysAgoSec, tenDaysAgoSec);

      const orphanHash = "ff" + "a".repeat(62);
      const orphanDir = join(tempUploadsDir, "ff");
      await mkdir(orphanDir, { recursive: true });
      const oldOrphanFile = join(orphanDir, `${orphanHash}-320.webp`);
      const recentOrphanFile = join(orphanDir, `${orphanHash}-640.webp`);
      await writeFile(oldOrphanFile, Buffer.from("old-orphan"));
      await writeFile(recentOrphanFile, Buffer.from("recent-orphan"));
      await utimes(oldOrphanFile, tenDaysAgoSec, tenDaysAgoSec);
      await utimes(recentOrphanFile, twoDaysAgoSec, twoDaysAgoSec);

      const outsideTarget = join(tempUploadsDir, "outside-keep.txt");
      await writeFile(outsideTarget, Buffer.from("keep"));
      const symHash = "ee" + "b".repeat(62);
      const symDir = join(tempUploadsDir, "ee");
      await mkdir(symDir, { recursive: true });
      const symLinkPath = join(symDir, `${symHash}-320.webp`);
      try {
        await symlink(outsideTarget, symLinkPath);
      } catch {
        // Windows without Developer Mode may disallow symlinks; skip symlink assertion if EPERM
      }

      // Trigger via scheduler + runOnce (tests full job pipeline & singleton dedupe)
      await queue.tickScheduler({ db: ctx.appDb, clock });
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });

      // Verify tokens: old-expired (> 30d) deleted, recent-expired kept
      const remainingTokens = await ctx.appDb.select().from(orderAccessToken);
      expect(remainingTokens.map((t) => t.label)).not.toContain("old-expired");
      expect(remainingTokens.map((t) => t.label)).toContain("recent-expired");

      // Verify rate limits
      const remainingRl = await ctx.appDb.select().from(rateLimit);
      expect(remainingRl.map((r) => r.key)).toEqual(["recent-rl-key"]);

      // Verify import rows
      const remainingImportRows = await ctx.appDb.select().from(importRow);
      expect(remainingImportRows.map((r) => r.batchId)).toEqual([recentBatch!.id]);

      // Verify old job (> 90d) removed while recent done job kept
      const allJobs = await ctx.appDb.select().from(job);
      expect(
        allJobs.some(
          (j) =>
            j.finishedAt &&
            j.finishedAt.getTime() === hundredDaysAgo.getTime(),
        ),
      ).toBe(false);
      expect(
        allJobs.some(
          (j) =>
            j.finishedAt && j.finishedAt.getTime() === tenDaysAgo.getTime(),
        ),
      ).toBe(true);

      // Verify media files
      await expect(stat(oldOrphanFile)).rejects.toThrow();
      await expect(stat(recentOrphanFile)).resolves.toBeDefined();
      await expect(stat(refFile)).resolves.toBeDefined();
      await expect(stat(outsideTarget)).resolves.toBeDefined();

      // Re-running maintenance.cleanup is idempotent
      await queue.enqueue(ctx.appDb, "maintenance.cleanup", {}, {
        dedupeKey: `manual-rerun-${randomUUID()}`,
      });
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });
      await expect(stat(recentOrphanFile)).resolves.toBeDefined();
      await expect(stat(refFile)).resolves.toBeDefined();

      // PII scan across all job payloads, domain_events, and audit_logs
      const [events, audits] = await Promise.all([
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(auditLog),
      ]);
      const combined = JSON.stringify({ allJobs, events, audits });
      expect(combined).not.toContain("Cliente Limpeza");
      expect(combined).not.toContain("limpeza@example.test");
      expect(combined).not.toContain("99999-9999");
    });
  },
);
