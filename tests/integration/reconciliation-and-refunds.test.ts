import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireOrderEmailHandler } from "@/app/_composition/jobs";
import { auditLog, domainEvent } from "@/lib/db/schema";
import { isErr, isOk } from "@/lib/result";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { applyStock } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import type { EmailMessage, EmailTransport } from "@/modules/notifications/dto";
import {
  cancelOrder,
  confirmOrder,
  createOrder,
  reviseOrder,
  startPreparing,
} from "@/modules/orders/commands";
import { order, orderItem } from "@/modules/orders/schema";
import {
  createPixPayment,
  processRefund,
  registerPaymentProcessEventHandler,
  registerPaymentProcessRefundHandler,
  requestRefund,
  retryRefund,
  runExpirePixPaymentsJob,
  runReconcilePaymentsJob,
} from "@/modules/payments/commands";
import { assertNoPaymentSensitiveData } from "@/modules/payments/dto";
import { PAYMENT_SYSTEM_ACTOR } from "@/modules/payments/policies";
import type { PaymentProvider } from "@/modules/payments/provider";
import { CieloPaymentProvider } from "@/modules/payments/providers/cielo";
import { FakePaymentProvider } from "@/modules/payments/providers/fake/fake-provider";
import {
  getOrderPaymentsForStaff,
  listPaymentPendencies,
} from "@/modules/payments/queries";
import { payment, paymentEvent, refund } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import {
  startMockCieloServer,
  type MockCieloServer,
} from "@/tests/fixtures/cielo/mock-server";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaff(
  role: StaffActor["role"],
  unitIds: string[],
  label: string,
): StaffActor {
  return {
    realm: "staff",
    id: randomUUID(),
    name: label,
    email: `${label.toLowerCase().replace(/\s+/g, ".")}@santaluzia.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

function makeMutableClock(initialIso: string) {
  let current = new Date(initialIso);
  return {
    now: () => new Date(current.getTime()),
    advanceMs: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
    set: (iso: string) => {
      current = new Date(iso);
    },
  };
}

describe.skipIf(!hasDatabase)(
  "F3b-05: Reconciliation, Pix expiration race, and refunds (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    let mockCielo: MockCieloServer;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      mockCielo = await startMockCieloServer();
    }, 30_000);

    afterAll(async () => {
      await mockCielo.close();
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
      mockCielo.reset();
    });

    async function seedConfirmedOnlineOrder(options?: {
      clock?: ReturnType<typeof makeMutableClock>;
      unitSlug?: string;
      priceCents?: number;
      qty?: number;
      providerName?: "fake" | "cielo";
      cieloProvider?: CieloPaymentProvider;
    }) {
      const clock = options?.clock ?? makeMutableClock("2026-12-05T12:00:00.000Z");
      const admin = makeStaff("admin", [], "Admin F3b05");
      const unit = await makeUnitWithProfile(ctx, {
        slug: options?.unitSlug ?? `unit-${randomUUID().slice(0, 6)}`,
      });
      await ctx.migratorPool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
         VALUES
           ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
           ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1)
         ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = EXCLUDED."value"`,
        [unit.id],
      );
      await setSetting(
        admin,
        "payments.pix.provider",
        options?.providerName ?? "fake",
        { db: ctx.appDb },
      );
      await setSetting(admin, "payments.pix.enabled", true, { db: ctx.appDb });
      await setSetting(admin, "payments.pixTtlMinutes", 30, { db: ctx.appDb });
      await setSetting(
        admin,
        "orders.notifyEmails",
        ["gerencia@santaluzia.test"],
        { unitId: unit.id, db: ctx.appDb },
      );

      const catRes = await createCategory(
        admin,
        {
          name: `Perfumaria ${randomUUID().slice(0, 6)}`,
          sellable: true,
          published: true,
        },
        { db: ctx.appDb },
      );
      if (isErr(catRes)) throw new Error(catRes.error.message);

      const priceCents = options?.priceCents ?? 1_000;
      const prodRes = await createProduct(
        admin,
        {
          name: `Sabonete Teste ${randomUUID().slice(0, 6)}`,
          description:
            "Descrição sintética de produto de perfumaria com mais de trinta caracteres para testes.",
          categoryId: catRes.value.id,
        },
        { db: ctx.appDb },
      );
      if (isErr(prodRes)) throw new Error(prodRes.error.message);

      await ctx.appDb.insert(productImage).values({
        productId: prodRes.value.id,
        storageKey: `products/${prodRes.value.id}/primary.webp`,
        width: 800,
        height: 800,
        alt: "Foto sintética",
        sort: 0,
        isPrimary: true,
      });

      const priceRes = await updateProductPrice(
        admin,
        { productId: prodRes.value.id, priceCents },
        { db: ctx.appDb },
      );
      if (isErr(priceRes)) throw new Error(priceRes.error.message);

      const pubRes = await publishProduct(
        admin,
        { productId: prodRes.value.id },
        { db: ctx.appDb },
      );
      if (isErr(pubRes)) throw new Error(pubRes.error.message);

      const stockRes = await applyStock(ctx.appDb, {
        unitId: unit.id,
        productId: prodRes.value.id,
        delta: 20,
        reason: "MANUAL_EDIT",
        actorId: admin.id,
        note: "seed f3b05",
        now: clock.now(),
      });
      if (isErr(stockRes)) throw new Error(stockRes.error.message);

      const envOverride =
        options?.providerName === "cielo"
          ? {
              CIELO_ENV: "sandbox",
              CIELO_MERCHANT_ID: mockCielo.merchantId,
              CIELO_MERCHANT_KEY: mockCielo.merchantKey,
              CIELO_API_URL: "https://apisandbox.cieloecommerce.cielo.com.br",
              CIELO_QUERY_URL:
                "https://apiquerysandbox.cieloecommerce.cielo.com.br",
              NODE_ENV: "test",
            }
          : { NODE_ENV: "test" };

      const ordRes = await createOrder(
        { realm: "anon" },
        {
          unitId: unit.id,
          fulfillmentType: "pickup",
          paymentMode: "online",
          contact: {
            name: "Maria Cliente Sintetica",
            email: "maria.sintetica@example.test",
            phone: "48999991111",
          },
          items: [{ productId: prodRes.value.id, quantity: options?.qty ?? 5 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, env: envOverride },
      );
      if (isErr(ordRes)) throw new Error(ordRes.error.message);

      const confRes = await confirmOrder(admin, ordRes.value.id, {
        db: ctx.appDb,
        clock,
      });
      if (isErr(confRes)) throw new Error(confRes.error.message);

      return { admin, unit, order: confRes.value, clock };
    }

    it("F3b-05 AC-1: lost webhook is recovered by payments.reconcile for BOTH fake and Cielo, with idempotency and failure backoff", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });

      // 1) Fake provider: create Pix, simulate PAID at provider WITHOUT webhook
      const s1 = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 2_500,
        qty: 2,
        providerName: "fake",
      });
      const p1Res = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: s1.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      expect(isOk(p1Res)).toBe(true);
      if (isErr(p1Res)) return;

      fake.simulatePaid(p1Res.value.providerRef);

      // Before 2 min: reconcile does NOT touch payment yet
      clock.advanceMs(60_000);
      const earlyRun = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
      });
      expect(earlyRun.checkedCount).toBe(0);

      // After 3 min: reconcile queries provider, sees PAID, marks payment & order PAID
      clock.advanceMs(2 * 60_000);
      const run1 = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
      });
      expect(run1.checkedCount).toBe(1);
      expect(run1.paidCount).toBe(1);

      const [ord1] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, s1.order.id));
      expect(ord1?.status).toBe("PAID");

      // Idempotent re-run does nothing
      const run1Again = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
      });
      expect(run1Again.checkedCount).toBe(0);

      // 2) Cielo adapter against local HTTP mock server: lost notification -> reconcile -> PAID
      const cieloProvider = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        pixProvider: "Cielo2",
        clock,
      });

      const s2 = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 3_000,
        qty: 1,
        providerName: "cielo",
      });
      const p2Res = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: s2.order.id },
        { db: ctx.appDb, clock, providers: { cielo: cieloProvider } },
      );
      expect(isOk(p2Res)).toBe(true);
      if (isErr(p2Res)) return;

      // Simulate transient 503 during reconcile -> backoff applied
      mockCielo.setFault("getSale", { type: "http", status: 503, remaining: 1 });
      clock.advanceMs(3 * 60_000);
      const faultRun = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { cielo: cieloProvider },
      });
      expect(faultRun.errorCount).toBe(1);

      const [backedOff] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, p2Res.value.id));
      expect(backedOff?.reconcileAttempts).toBe(1);
      expect(backedOff?.reconcileNextAttemptAt).not.toBeNull();

      // Within backoff window (1 min): skipped
      clock.advanceMs(60_000);
      const skippedRun = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { cielo: cieloProvider },
      });
      expect(skippedRun.checkedCount).toBe(0);

      // Simulate Cielo Pix paid WITHOUT sending any notification, then advance past backoff (2 min)
      mockCielo.setSaleStatus(p2Res.value.providerRef, 2);
      clock.advanceMs(2 * 60_000);
      const cieloRun = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { cielo: cieloProvider },
      });
      expect(cieloRun.checkedCount).toBe(1);
      expect(cieloRun.paidCount).toBe(1);

      const [ord2] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, s2.order.id));
      expect(ord2?.status).toBe("PAID");
    });

    it("F3b-05 AC-2: expire_pix confirms with provider once before expiring and marks PAID instead of EXPIRED on race", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });

      const sPaid = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 2_000,
        qty: 1,
      });
      const pPaidRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: sPaid.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pPaidRes)) throw new Error(pPaidRes.error.message);

      const sUnpaid = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 2_000,
        qty: 1,
      });
      const pUnpaidRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: sUnpaid.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pUnpaidRes)) throw new Error(pUnpaidRes.error.message);

      // Customer paid sPaid right before expiration, webhook not yet processed
      fake.simulatePaid(pPaidRes.value.providerRef);

      // Advance past 30 min Pix TTL
      clock.advanceMs(31 * 60_000);
      const expireRes = await runExpirePixPaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
      });

      expect(expireRes.paidCount).toBe(1);
      expect(expireRes.expiredCount).toBe(1);
      expect(expireRes.paymentIds).toEqual([pUnpaidRes.value.id]);

      const [paidRow] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, pPaidRes.value.id));
      expect(paidRow?.status).toBe("PAID");

      const [paidOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, sPaid.order.id));
      expect(paidOrder?.status).toBe("PAID");

      const [unpaidRow] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, pUnpaidRes.value.id));
      expect(unpaidRow?.status).toBe("EXPIRED");
    });

    it("F3b-05 AC-3: rejects refund above balance, supports partial + remaining -> REFUNDED, and serializes concurrent requests", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const queue = createJobQueue({ db: ctx.appDb, clock });
      registerPaymentProcessRefundHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { fake },
      });

      const s = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 1_000,
        qty: 5, // total 5000
      });
      const manager = makeStaff("manager", [s.unit.id], "Gerente AC3");

      const pRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: s.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pRes)) throw new Error(pRes.error.message);
      fake.simulatePaid(pRes.value.providerRef);
      clock.advanceMs(3 * 60_000);
      await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
        jobQueue: queue,
      });

      // Over-balance rejected
      const over = await requestRefund(
        manager,
        { orderId: s.order.id, amountCents: 5_001, reason: "Teste excesso" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isErr(over) && over.error.code === "ValidationError").toBe(true);

      // Concurrency: two simultaneous 3000-cent requests against a 5000-cent payment -> ONLY ONE succeeds
      const [c1, c2] = await Promise.all([
        requestRefund(
          manager,
          { orderId: s.order.id, amountCents: 3_000, reason: "Concorrente 1" },
          { db: ctx.appDb, clock, jobQueue: queue },
        ),
        requestRefund(
          manager,
          { orderId: s.order.id, amountCents: 3_000, reason: "Concorrente 2" },
          { db: ctx.appDb, clock, jobQueue: queue },
        ),
      ]);
      const successes = [c1, c2].filter(isOk);
      const failures = [c1, c2].filter(isErr);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      // Process first partial refund (3000) -> payment becomes PARTIALLY_REFUNDED
      await queue.runOnce({ db: ctx.appDb, clock });
      const [afterPartial] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, pRes.value.id));
      expect(afterPartial?.status).toBe("PARTIALLY_REFUNDED");

      // Request remaining 2000 -> total 5000 -> payment becomes REFUNDED
      const remRes = await requestRefund(
        manager,
        { orderId: s.order.id, amountCents: 2_000, reason: "Saldo restante" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(remRes)).toBe(true);
      await queue.runOnce({ db: ctx.appDb, clock });

      const [afterFull] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, pRes.value.id));
      expect(afterFull?.status).toBe("REFUNDED");
    });

    it("F3b-05 AC-4: process_refund retry never double-refunds even after crash following provider acceptance", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const s = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 2_500,
        qty: 2, // 5000
      });
      const manager = makeStaff("manager", [s.unit.id], "Gerente AC4");

      const pRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: s.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pRes)) throw new Error(pRes.error.message);
      fake.simulatePaid(pRes.value.providerRef);
      clock.advanceMs(3 * 60_000);
      await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
      });

      const rRes = await requestRefund(
        manager,
        { orderId: s.order.id, amountCents: 5_000, reason: "Estorno AC-4" },
        { db: ctx.appDb, clock },
      );
      if (isErr(rRes)) throw new Error(rRes.error.message);

      // Wrap fake provider so the 1st refund() call SUCCEEDS at provider then throws a simulated crash
      let providerRefundCalls = 0;
      const flakyAfterAccept: PaymentProvider = {
        name: "fake",
        capabilities: fake.capabilities,
        createPix: (i) => fake.createPix(i),
        createCardCharge: (i) => fake.createCardCharge(i),
        getPayment: (ref) => fake.getPayment(ref),
        verifyWebhook: (b, h) => fake.verifyWebhook(b, h),
        parseWebhook: (b) => fake.parseWebhook(b),
        refund: async (input) => {
          providerRefundCalls += 1;
          await fake.refund(input);
          if (providerRefundCalls === 1) {
            throw new Error("SIMULATED_NETWORK_DROP_AFTER_PROVIDER_ACCEPTED");
          }
          throw new Error("SHOULD_NOT_CALL_PROVIDER_REFUND_TWICE");
        },
      };

      // Attempt 1: provider accepts refund, then network drops before DB commit
      await expect(
        processRefund(rRes.value.id, {
          db: ctx.appDb,
          clock,
          providers: { fake: flakyAfterAccept },
          attempt: 1,
          maxAttempts: 5,
        }),
      ).rejects.toThrow("SIMULATED_NETWORK_DROP_AFTER_PROVIDER_ACCEPTED");
      expect(providerRefundCalls).toBe(1);

      // Attempt 2: pre-check via getPayment sees REFUNDED -> completes WITHOUT calling provider.refund() again!
      const retryRes = await processRefund(rRes.value.id, {
        db: ctx.appDb,
        clock,
        providers: { fake: flakyAfterAccept },
        attempt: 2,
        maxAttempts: 5,
      });
      expect(isOk(retryRes) && retryRes.value.outcome === "done").toBe(true);
      expect(providerRefundCalls).toBe(1);

      // Attempt 3: already done -> idempotent no-op
      const thirdRes = await processRefund(rRes.value.id, {
        db: ctx.appDb,
        clock,
        providers: { fake: flakyAfterAccept },
        attempt: 3,
        maxAttempts: 5,
      });
      expect(isOk(thirdRes) && thirdRes.value.outcome === "already_done").toBe(
        true,
      );
      expect(providerRefundCalls).toBe(1);
    });

    it("F3b-05 AC-5: cancelling a paid order creates full refund, transitions CANCELLED -> REFUNDED, and sends order.refund_done ONCE", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const sentEmails: EmailMessage[] = [];
      const transport: EmailTransport = {
        async send(msg) {
          sentEmails.push(msg);
          return { messageId: `msg-${sentEmails.length}` };
        },
      };

      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: { transport, from: "loja@santaluzia.test" },
      });
      registerPaymentProcessEventHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { fake },
      });
      registerPaymentProcessRefundHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { fake },
      });

      const s = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 1_500,
        qty: 2, // 3000
      });
      const manager = makeStaff("manager", [s.unit.id], "Gerente AC5");

      const pRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: s.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pRes)) throw new Error(pRes.error.message);
      fake.simulatePaid(pRes.value.providerRef);
      clock.advanceMs(3 * 60_000);
      await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
        jobQueue: queue,
      });

      // Cancel paid order -> automatically creates full refund in SAME tx
      const cancelled = await cancelOrder(
        manager,
        { orderId: s.order.id, reasonCode: "customer_request" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(cancelled)).toBe(true);

      const refundsBefore = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.orderId, s.order.id));
      expect(refundsBefore).toHaveLength(1);
      expect(refundsBefore[0]?.amountCents).toBe(3_000);
      expect(refundsBefore[0]?.status).toBe("requested");

      // Drain job queue (runs payments.process_refund + notifications.send_email)
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });

      const [finalOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, s.order.id));
      expect(finalOrder?.status).toBe("REFUNDED");
      expect(finalOrder?.refundedCents).toBe(finalOrder?.totalCents);
      expect(finalOrder?.refundedCents).toBe(3_000);

      const refundDoneEmails = sentEmails.filter((e) =>
        e.subject.includes("Reembolso concluído"),
      );
      expect(refundDoneEmails).toHaveLength(1);
      expect(refundDoneEmails[0]?.to).toBe("maria.sintetica@example.test");
    });

    it("F3b-05 AC-6: revising a paid order down by R$ 10 creates 1000-cent partial refund, keeps order status, and respects refunded_cents <= total_cents CHECK", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const queue = createJobQueue({ db: ctx.appDb, clock });
      registerPaymentProcessRefundHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { fake },
      });

      const s = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 1_000, // R$ 10 each
        qty: 5, // R$ 50 total
      });
      const manager = makeStaff("manager", [s.unit.id], "Gerente AC6");

      const pRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: s.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pRes)) throw new Error(pRes.error.message);
      fake.simulatePaid(pRes.value.providerRef);
      clock.advanceMs(3 * 60_000);
      await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
        jobQueue: queue,
      });

      // Move to PREPARING (revisable status after payment)
      const prep = await startPreparing(manager, s.order.id, {
        db: ctx.appDb,
        clock,
      });
      expect(isOk(prep)).toBe(true);

      const [itemRow] = await ctx.appDb
        .select()
        .from(orderItem)
        .where(eq(orderItem.orderId, s.order.id));
      expect(itemRow).toBeDefined();

      // Reduce qty 5 -> 4 (-R$ 10 = -1000 cents)
      const revised = await reviseOrder(
        manager,
        {
          orderId: s.order.id,
          expectedRevision: 0,
          reasonCode: "out_of_stock",
          adjustments: [{ itemId: itemRow!.id, newQuantity: 4 }],
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(revised)).toBe(true);

      const refunds = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.orderId, s.order.id));
      expect(refunds).toHaveLength(1);
      expect(refunds[0]?.amountCents).toBe(1_000);
      expect(refunds[0]?.status).toBe("requested");

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 10 });

      const [ordAfter] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, s.order.id));
      expect(ordAfter?.status).toBe("PREPARING"); // stays PREPARING (not CANCELLED)
      expect(ordAfter?.totalCents).toBe(4_000);
      expect(ordAfter?.refundedCents).toBe(1_000); // respects CHECK 1000 <= 4000

      const [payAfter] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, pRes.value.id));
      expect(payAfter?.status).toBe("PARTIALLY_REFUNDED");

      // Follow-up: cancel the adjusted order -> remaining 4000 refunded without violating CHECK
      const cancelAfter = await cancelOrder(
        manager,
        { orderId: s.order.id, reasonCode: "customer_request" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(cancelAfter)).toBe(true);
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 10 });

      const [ordFinal] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, s.order.id));
      expect(ordFinal?.status).toBe("REFUNDED");
      expect(ordFinal?.refundedCents).toBe(ordFinal?.totalCents); // 4000 <= 4000
    });

    it("F3b-05 AC-7: attendant denied refund/pendencies (Forbidden); manager of unit A gets 404 (NotFound) on unit B", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const unitA = await makeUnitWithProfile(ctx, { slug: "unit-a-ac7" });
      const sB = await seedConfirmedOnlineOrder({
        clock,
        unitSlug: "unit-b-ac7",
        priceCents: 2_000,
        qty: 1,
      });

      const pRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: sB.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pRes)) throw new Error(pRes.error.message);
      fake.simulatePaid(pRes.value.providerRef);
      clock.advanceMs(3 * 60_000);
      await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
      });

      const attendantB = makeStaff("attendant", [sB.unit.id], "Atendente B");
      const managerA = makeStaff("manager", [unitA.id], "Gerente A");
      const managerB = makeStaff("manager", [sB.unit.id], "Gerente B");

      // Attendant of unit B denied refund and pendencies
      const attRefund = await requestRefund(
        attendantB,
        { orderId: sB.order.id, amountCents: 1_000, reason: "Teste atendente" },
        { db: ctx.appDb, clock },
      );
      expect(isErr(attRefund) && attRefund.error.code === "Forbidden").toBe(
        true,
      );
      const attPendencies = await listPaymentPendencies(
        attendantB,
        { unitId: sB.unit.id },
        { db: ctx.appDb, clock },
      );
      expect(
        isErr(attPendencies) && attPendencies.error.code === "Forbidden",
      ).toBe(true);

      // Manager of unit A gets NotFound (404) for unit B order, panel, and pendencies
      const crossRefund = await requestRefund(
        managerA,
        { orderId: sB.order.id, amountCents: 1_000, reason: "Cross unit" },
        { db: ctx.appDb, clock },
      );
      expect(isErr(crossRefund) && crossRefund.error.code === "NotFound").toBe(
        true,
      );
      const crossPanel = await getOrderPaymentsForStaff(managerA, sB.order.id, {
        db: ctx.appDb,
        clock,
      });
      expect(isErr(crossPanel) && crossPanel.error.code === "NotFound").toBe(
        true,
      );
      const crossPendencies = await listPaymentPendencies(
        managerA,
        { unitId: sB.unit.id },
        { db: ctx.appDb, clock },
      );
      expect(
        isErr(crossPendencies) && crossPendencies.error.code === "NotFound",
      ).toBe(true);

      // Manager of unit B succeeds
      const okRefund = await requestRefund(
        managerB,
        { orderId: sB.order.id, amountCents: 1_000, reason: "Gerente B ok" },
        { db: ctx.appDb, clock },
      );
      expect(isOk(okRefund)).toBe(true);
    });

    it("F3b-05 AC-8 & PII scan: failed refund appears in pendencies, alerts manager, can be retried, and zero PII/secrets leak", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const sentEmails: EmailMessage[] = [];
      const transport: EmailTransport = {
        async send(msg) {
          sentEmails.push(msg);
          return { messageId: `msg-${sentEmails.length}` };
        },
      };

      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: { transport, from: "loja@santaluzia.test" },
      });

      const s = await seedConfirmedOnlineOrder({
        clock,
        priceCents: 4_000,
        qty: 1,
      });
      const manager = makeStaff("manager", [s.unit.id], "Gerente AC8");

      const pRes = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: s.order.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (isErr(pRes)) throw new Error(pRes.error.message);
      fake.simulatePaid(pRes.value.providerRef);
      clock.advanceMs(3 * 60_000);
      await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
        jobQueue: queue,
      });

      const rRes = await requestRefund(
        manager,
        { orderId: s.order.id, amountCents: 4_000, reason: "Teste falha AC-8" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      if (isErr(rRes)) throw new Error(rRes.error.message);

      // Provider fails definitively (non-retriable)
      const failingProvider: PaymentProvider = {
        name: "fake",
        capabilities: fake.capabilities,
        createPix: (i) => fake.createPix(i),
        createCardCharge: (i) => fake.createCardCharge(i),
        getPayment: (ref) => fake.getPayment(ref),
        verifyWebhook: (b, h) => fake.verifyWebhook(b, h),
        parseWebhook: (b) => fake.parseWebhook(b),
        refund: async () => {
          const e = Object.assign(new Error("Gateway rejected refund"), {
            code: "GATEWAY_REFUND_REJECTED",
            retriable: false,
          });
          throw e;
        },
      };

      const failRun = await processRefund(rRes.value.id, {
        db: ctx.appDb,
        clock,
        providers: { fake: failingProvider },
        jobQueue: queue,
        attempt: 1,
        maxAttempts: 5,
      });
      expect(isOk(failRun) && failRun.value.outcome === "failed").toBe(true);

      // Drain alert email
      registerPaymentProcessRefundHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { fake },
      });
      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });

      const alertEmails = sentEmails.filter((e) =>
        e.subject.includes("falha de reembolso"),
      );
      expect(alertEmails).toHaveLength(1);
      expect(alertEmails[0]?.to).toBe("gerencia@santaluzia.test");

      // Appears in listPaymentPendencies (NO PII!)
      const pendencies = await listPaymentPendencies(
        manager,
        { unitId: s.unit.id },
        { db: ctx.appDb, clock },
      );
      expect(isOk(pendencies)).toBe(true);
      if (isErr(pendencies)) return;
      expect(pendencies.value.failedRefunds).toHaveLength(1);
      expect(pendencies.value.failedRefunds[0]?.id).toBe(rRes.value.id);
      expect(pendencies.value.failedRefunds[0]?.failureCode).toBe(
        "GATEWAY_REFUND_REJECTED",
      );
      expect(JSON.stringify(pendencies.value)).not.toContain(
        "maria.sintetica@example.test",
      );
      expect(JSON.stringify(pendencies.value)).not.toContain("48999991111");

      // Manager retries -> succeeds with healthy fake provider
      clock.advanceMs(5_000);
      const retried = await retryRefund(
        manager,
        { refundId: rRes.value.id },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(retried) && retried.value.status === "requested").toBe(true);

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 20 });

      const [doneRefund] = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.id, rRes.value.id));
      expect(doneRefund?.status).toBe("done");

      // PII & secret scan across audit_log, domain_event, job, payment_event
      const [audits, events, jobs, payEvents] = await Promise.all([
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
        ctx.appDb.select().from(paymentEvent),
      ]);

      const serialized = JSON.stringify({ audits, events, jobs, payEvents });
      expect(serialized).not.toContain("maria.sintetica@example.test");
      expect(serialized).not.toContain("Maria Cliente Sintetica");
      expect(serialized).not.toContain("48999991111");
      expect(serialized).not.toContain(mockCielo.merchantKey);
      for (const row of audits) assertNoPaymentSensitiveData(row.payload);
      for (const row of events) assertNoPaymentSensitiveData(row.payload);
      for (const row of jobs) assertNoPaymentSensitiveData(row.data);
      for (const row of payEvents) assertNoPaymentSensitiveData(row.payload);
    });
  },
);
