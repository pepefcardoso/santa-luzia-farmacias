import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as cieloWebhookPost } from "@/app/api/webhooks/cielo/route";
import { auditLog } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { applyStock, reserve } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import { order, orderStatusHistory } from "@/modules/orders/schema";
import {
  createPixPayment,
  handleProviderEvent,
  processEvent,
  registerPaymentProcessEventHandler,
  runExpirePixPaymentsJob,
} from "@/modules/payments/commands";
import { assertNoPaymentSensitiveData } from "@/modules/payments/dto";
import { CieloPaymentProvider } from "@/modules/payments/providers/cielo";
import { PagBankPaymentProvider } from "@/modules/payments/providers/pagbank";
import { payment, paymentEvent } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import {
  startMockCieloServer,
  type MockCieloServer,
} from "@/tests/fixtures/cielo/mock-server";
import {
  startMockPagBankServer,
  type MockPagBankServer,
} from "@/tests/fixtures/pagbank/mock-server";
import { makeOrder, makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const SYNTHETIC_PAGBANK_PAYER = {
  name: "Maria Teste Sintetica",
  email: "maria.sintetica@example.test",
  tax_id: "11144477735",
} as const;

function makeAdmin(): StaffActor {
  return {
    realm: "staff",
    id: randomUUID(),
    name: "Admin Cielo",
    email: "admin-cielo@santaluzia.test",
    role: "admin",
    unitIds: [],
    isAdmin: true,
  };
}

function createAdvancingClock(iso: string) {
  let currentMs = new Date(iso).getTime();
  return {
    now: () => new Date(currentMs),
    advanceMs: (ms: number) => {
      currentMs += ms;
    },
  };
}

async function seedAwaitingPaymentOrder(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  clock: { now: () => Date },
  options?: { priceCents?: number; provider?: "cielo" | "pagbank" | "fake" },
) {
  const unit = await makeUnitWithProfile(ctx);
  await setSetting(admin, "checkout.enabled", true, {
    unitId: unit.id,
    db: ctx.appDb,
  });
  await setSetting(
    admin,
    "payments.pix.provider",
    options?.provider ?? "cielo",
    { db: ctx.appDb },
  );
  await setSetting(admin, "payments.pix.enabled", true, { db: ctx.appDb });
  await setSetting(admin, "payments.pixTtlMinutes", 30, { db: ctx.appDb });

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

  const priceCents = options?.priceCents ?? 4590;
  const prodRes = await createProduct(
    admin,
    {
      name: `Shampoo Cielo ${randomUUID().slice(0, 6)}`,
      description:
        "Descrição sintética de produto de perfumaria para testes de integração Pix Cielo.",
      categoryId: catRes.value.id,
    },
    { db: ctx.appDb },
  );
  if (isErr(prodRes)) throw new Error(prodRes.error.message);

  const priceRes = await updateProductPrice(
    admin,
    { productId: prodRes.value.id, priceCents },
    { db: ctx.appDb },
  );
  if (isErr(priceRes)) throw new Error(priceRes.error.message);

  await ctx.appDb.insert(productImage).values({
    productId: prodRes.value.id,
    storageKey: `products/${prodRes.value.id}/primary.webp`,
    width: 800,
    height: 800,
    alt: "Imagem sintética",
    sort: 0,
    isPrimary: true,
  });

  const pubRes = await publishProduct(
    admin,
    { productId: prodRes.value.id },
    { db: ctx.appDb },
  );
  if (isErr(pubRes)) throw new Error(pubRes.error.message);

  const stockRes = await applyStock(ctx.appDb, {
    unitId: unit.id,
    productId: prodRes.value.id,
    delta: 10,
    reason: "MANUAL_EDIT",
    actorId: admin.id,
    note: "Carga inicial sintética Cielo",
    now: clock.now(),
  });
  if (isErr(stockRes)) throw new Error(stockRes.error.message);

  const seededOrder = await makeOrder(ctx, {
    unitId: unit.id,
    productId: prodRes.value.id,
    quantity: 1,
    unitPriceCents: priceCents,
    status: "AWAITING_PAYMENT",
    paymentMode: "online",
    fulfillmentType: "pickup",
  });

  const reserveRes = await reserve(ctx.appDb, {
    unitId: unit.id,
    referenceType: "order",
    referenceId: seededOrder.id,
    lines: [{ productId: prodRes.value.id, qty: 1 }],
    expiresAt: new Date(clock.now().getTime() + 60 * 60_000),
    now: clock.now(),
  });
  if (isErr(reserveRes)) throw new Error(reserveRes.error.message);

  return { unit, product: prodRes.value, order: seededOrder };
}

describe.skipIf(!hasDatabase)(
  "F3b-04 Cielo Pix adapter & webhook (integration)",
  () => {
    let ctx: IntegrationDbContext;
    let mockCielo: MockCieloServer;
    let mockPagBank: MockPagBankServer;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      mockCielo = await startMockCieloServer();
      mockPagBank = await startMockPagBankServer();
    }, 30_000);

    afterAll(async () => {
      await mockCielo.close();
      await mockPagBank.close();
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
      mockCielo.reset();
      mockPagBank.reset();
    });

    it("AC-2: unknown PaymentId notification returns 200 with zero effect and zero payment/payment_event rows", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const provider = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });
      const unknownPaymentId = "00000000-0000-4000-8000-ffffffffffff";
      const notif = mockCielo.buildNotification(unknownPaymentId, 1);

      const res = await handleProviderEvent(
        "cielo",
        notif.rawBody,
        notif.headers,
        {
          db: ctx.appDb,
          clock,
          providers: { cielo: provider },
        },
      );

      expect(isOk(res)).toBe(true);
      if (isOk(res)) {
        expect(res.value.accepted).toBe(true);
        expect(res.value.paymentEventId).toBeNull();
      }

      const paymentRows = await ctx.appDb.select().from(payment);
      const eventRows = await ctx.appDb.select().from(paymentEvent);
      const jobRows = await ctx.appDb.select().from(job);
      expect(paymentRows).toHaveLength(0);
      expect(eventRows).toHaveLength(0);
      expect(jobRows).toHaveLength(0);

      // Also verify malformed payload via HTTP Route Handler returns 400
      const invalidReq = new NextRequest("http://localhost:3000/api/webhooks/cielo", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.10",
        },
        body: JSON.stringify({ PaymentId: "not-a-uuid", ChangeType: 99 }),
      });
      // Inject valid Cielo env so route handler resolves provider
      const prevEnv = {
        CIELO_ENV: process.env.CIELO_ENV,
        CIELO_MERCHANT_ID: process.env.CIELO_MERCHANT_ID,
        CIELO_MERCHANT_KEY: process.env.CIELO_MERCHANT_KEY,
        CIELO_API_URL: process.env.CIELO_API_URL,
        CIELO_QUERY_URL: process.env.CIELO_QUERY_URL,
      };
      process.env.CIELO_ENV = "sandbox";
      process.env.CIELO_MERCHANT_ID = mockCielo.merchantId;
      process.env.CIELO_MERCHANT_KEY = mockCielo.merchantKey;
      process.env.CIELO_API_URL = "https://apisandbox.cieloecommerce.cielo.com.br";
      process.env.CIELO_QUERY_URL =
        "https://apiquerysandbox.cieloecommerce.cielo.com.br";

      try {
        const badRes = await cieloWebhookPost(invalidReq);
        expect(badRes.status).toBe(400);

        // Unknown PaymentId via actual route handler returns 200 and creates nothing
        const unknownReq = new NextRequest(
          "http://localhost:3000/api/webhooks/cielo",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "198.51.100.11",
            },
            body: notif.rawBody,
          },
        );
        const okRes = await cieloWebhookPost(unknownReq);
        expect(okRes.status).toBe(200);
        expect(await ctx.appDb.select().from(paymentEvent)).toHaveLength(0);
      } finally {
        for (const [k, v] of Object.entries(prevEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });

    it("AC-3: forged notification has no effect while Cielo reports pending; transitions to PAID once when confirmed; divergent amount triggers needs_review", async () => {
      const admin = makeAdmin();
      const clock = createAdvancingClock("2026-12-05T12:00:00.000Z");
      const seeded = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 4590,
        provider: "cielo",
      });

      const queue = createJobQueue({ db: ctx.appDb, clock });
      const provider = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });
      registerPaymentProcessEventHandler(queue, {
        db: ctx.appDb,
        providers: { cielo: provider },
      });

      const createdRes = await createPixPayment(
        admin,
        { orderId: seeded.order.id },
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      expect(isOk(createdRes)).toBe(true);
      if (!isOk(createdRes)) return;
      const providerRef = createdRes.value.providerRef;

      // 1) Forged notification while Cielo still reports Status: 12 (Pending)
      const forgedNotif = mockCielo.buildNotification(providerRef, 1);
      const forgedHandle = await handleProviderEvent(
        "cielo",
        forgedNotif.rawBody,
        forgedNotif.headers,
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      expect(isOk(forgedHandle)).toBe(true);
      if (!isOk(forgedHandle) || !forgedHandle.value.paymentEventId) return;

      const forgedProcess = await processEvent(
        forgedHandle.value.paymentEventId,
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      expect(isOk(forgedProcess)).toBe(true);
      if (isOk(forgedProcess)) {
        expect(forgedProcess.value.outcome).toBe("unchanged");
        expect(forgedProcess.value.currentStatus).toBe("PENDING");
      }

      const [orderStillPending] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, seeded.order.id));
      expect(orderStillPending?.status).toBe("AWAITING_PAYMENT");

      // 2) Now Cielo confirms PAID with matching amount (clock advances 5 min)
      clock.advanceMs(5 * 60_000);
      mockCielo.markSalePaid(providerRef, {
        amountCents: 4590,
        receivedDate: "2026-12-05 09:05:00",
      });

      const realNotif = mockCielo.buildNotification(providerRef, 1);
      const realHandle = await handleProviderEvent(
        "cielo",
        realNotif.rawBody,
        realNotif.headers,
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      expect(isOk(realHandle)).toBe(true);
      if (!isOk(realHandle) || !realHandle.value.paymentEventId) return;

      const paidProcess = await processEvent(realHandle.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { cielo: provider },
      });
      expect(isOk(paidProcess)).toBe(true);
      if (isOk(paidProcess)) {
        expect(paidProcess.value.outcome).toBe("paid");
        expect(paidProcess.value.currentStatus).toBe("PAID");
      }

      const [orderPaid] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, seeded.order.id));
      expect(orderPaid?.status).toBe("PAID");

      // Second notification after PAID does NOT call markPaid a second time
      clock.advanceMs(60_000);
      const afterPaidHandle = await handleProviderEvent(
        "cielo",
        realNotif.rawBody,
        realNotif.headers,
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      if (isOk(afterPaidHandle) && afterPaidHandle.value.paymentEventId) {
        await processEvent(afterPaidHandle.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        });
      }
      const paidTransitions = (
        await ctx.appDb
          .select()
          .from(orderStatusHistory)
          .where(eq(orderStatusHistory.orderId, seeded.order.id))
      ).filter((h) => h.toStatus === "PAID");
      expect(paidTransitions).toHaveLength(1);

      // 3) Divergent amount -> needs_review (order does NOT transition to PAID)
      const seededMismatch = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 3000,
        provider: "cielo",
      });
      const mismatchPix = await createPixPayment(
        admin,
        { orderId: seededMismatch.order.id },
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      expect(isOk(mismatchPix)).toBe(true);
      if (!isOk(mismatchPix)) return;

      mockCielo.markSalePaid(mismatchPix.value.providerRef, {
        amountCents: 2500, // divergent from 3000!
      });
      const mismatchNotif = mockCielo.buildNotification(
        mismatchPix.value.providerRef,
        1,
      );
      const mismatchHandle = await handleProviderEvent(
        "cielo",
        mismatchNotif.rawBody,
        mismatchNotif.headers,
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      expect(isOk(mismatchHandle)).toBe(true);
      if (!isOk(mismatchHandle) || !mismatchHandle.value.paymentEventId) return;

      const mismatchProcess = await processEvent(
        mismatchHandle.value.paymentEventId,
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { cielo: provider },
        },
      );
      expect(isOk(mismatchProcess)).toBe(true);
      if (isOk(mismatchProcess)) {
        expect(mismatchProcess.value.outcome).toBe("needs_review");
      }

      const [mismatchPayment] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, mismatchPix.value.id));
      expect(mismatchPayment?.needsReview).toBe(true);
      expect(mismatchPayment?.reviewReason).toBe("amount_mismatch");

      const [mismatchOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, seededMismatch.order.id));
      expect(mismatchOrder?.status).toBe("AWAITING_PAYMENT");
    });

    it("AC-4: MerchantKey and MerchantId never leak to logger, audit_log, payment_event, or job payloads", async () => {
      const admin = makeAdmin();
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const seeded = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        provider: "cielo",
      });

      const logLines: string[] = [];
      const destination = new Writable({
        write(chunk, _encoding, cb) {
          logLines.push(chunk.toString("utf8"));
          cb();
        },
      });
      const capturedLogger = createLogger({ level: "debug", destination });

      const provider = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
        logger: capturedLogger,
      });

      const created = await createPixPayment(
        admin,
        { orderId: seeded.order.id },
        { db: ctx.appDb, clock, providers: { cielo: provider } },
      );
      expect(isOk(created)).toBe(true);
      if (!isOk(created)) return;

      mockCielo.markSalePaid(created.value.providerRef);
      const notif = mockCielo.buildNotification(created.value.providerRef, 1);
      const handled = await handleProviderEvent(
        "cielo",
        notif.rawBody,
        notif.headers,
        { db: ctx.appDb, clock, providers: { cielo: provider } },
      );
      if (isOk(handled) && handled.value.paymentEventId) {
        await processEvent(handled.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          providers: { cielo: provider },
        });
      }

      const events = await ctx.appDb.select().from(paymentEvent);
      for (const ev of events) {
        expect(() => assertNoPaymentSensitiveData(ev.payload)).not.toThrow();
      }
      const audits = await ctx.appDb.select().from(auditLog);
      const jobs = await ctx.appDb.select().from(job);

      const serialized = JSON.stringify({
        logs: logLines,
        events,
        audits,
        jobs,
      });
      expect(serialized).not.toContain(mockCielo.merchantKey);
      expect(serialized).not.toContain(mockCielo.merchantId);
    });

    it("AC-5: switches payments.pix.provider from pagbank to cielo and back without changing domain code", async () => {
      const admin = makeAdmin();
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");

      const pagbankProvider = new PagBankPaymentProvider({
        baseUrl: mockPagBank.baseUrl,
        token: mockPagBank.token,
        appUrl: "https://loja.example.test",
        clock,
        resolvePayer: () => SYNTHETIC_PAGBANK_PAYER,
      });
      const cieloProvider = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });
      const providers = {
        pagbank: pagbankProvider,
        cielo: cieloProvider,
      };

      // Step 1: payments.pix.provider = pagbank
      const order1 = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 2100,
        provider: "pagbank",
      });
      const pix1 = await createPixPayment(
        admin,
        { orderId: order1.order.id },
        { db: ctx.appDb, clock, providers },
      );
      expect(isOk(pix1)).toBe(true);
      if (!isOk(pix1)) return;
      expect(pix1.value.provider).toBe("pagbank");

      mockPagBank.markOrderPaid(pix1.value.providerRef);
      const pbWebhook = mockPagBank.buildSignedWebhook(pix1.value.providerRef);
      const pbHandled = await handleProviderEvent(
        "pagbank",
        pbWebhook.rawBody,
        pbWebhook.headers,
        { db: ctx.appDb, clock, providers },
      );
      expect(isOk(pbHandled)).toBe(true);
      if (!isOk(pbHandled) || !pbHandled.value.paymentEventId) return;
      const pbProcessed = await processEvent(pbHandled.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        providers,
      });
      expect(isOk(pbProcessed) && pbProcessed.value.outcome === "paid").toBe(
        true,
      );

      // Step 2: Switch setting to cielo (zero code change!)
      const setCieloRes = await setSetting(
        admin,
        "payments.pix.provider",
        "cielo",
        { db: ctx.appDb },
      );
      expect(isOk(setCieloRes)).toBe(true);

      const order2 = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 3200,
        provider: "cielo",
      });
      const pix2 = await createPixPayment(
        admin,
        { orderId: order2.order.id },
        { db: ctx.appDb, clock, providers },
      );
      expect(isOk(pix2)).toBe(true);
      if (!isOk(pix2)) return;
      expect(pix2.value.provider).toBe("cielo");

      mockCielo.markSalePaid(pix2.value.providerRef);
      const cieloNotif = mockCielo.buildNotification(pix2.value.providerRef, 1);
      const cieloHandled = await handleProviderEvent(
        "cielo",
        cieloNotif.rawBody,
        cieloNotif.headers,
        { db: ctx.appDb, clock, providers },
      );
      expect(isOk(cieloHandled)).toBe(true);
      if (!isOk(cieloHandled) || !cieloHandled.value.paymentEventId) return;
      const cieloProcessed = await processEvent(
        cieloHandled.value.paymentEventId,
        { db: ctx.appDb, clock, providers },
      );
      expect(
        isOk(cieloProcessed) && cieloProcessed.value.outcome === "paid",
      ).toBe(true);

      // Step 3: Switch setting back to pagbank
      const setPagBankRes = await setSetting(
        admin,
        "payments.pix.provider",
        "pagbank",
        { db: ctx.appDb },
      );
      expect(isOk(setPagBankRes)).toBe(true);

      const order3 = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 1500,
        provider: "pagbank",
      });
      const pix3 = await createPixPayment(
        admin,
        { orderId: order3.order.id },
        { db: ctx.appDb, clock, providers },
      );
      expect(isOk(pix3)).toBe(true);
      if (isOk(pix3)) {
        expect(pix3.value.provider).toBe("pagbank");
      }
    });

    it("AC-6: enforces per-IP rate limit (429) on POST /api/webhooks/cielo", async () => {
      const prevEnv = {
        CIELO_ENV: process.env.CIELO_ENV,
        CIELO_MERCHANT_ID: process.env.CIELO_MERCHANT_ID,
        CIELO_MERCHANT_KEY: process.env.CIELO_MERCHANT_KEY,
        CIELO_API_URL: process.env.CIELO_API_URL,
        CIELO_QUERY_URL: process.env.CIELO_QUERY_URL,
      };
      process.env.CIELO_ENV = "sandbox";
      process.env.CIELO_MERCHANT_ID = mockCielo.merchantId;
      process.env.CIELO_MERCHANT_KEY = mockCielo.merchantKey;
      process.env.CIELO_API_URL = "https://apisandbox.cieloecommerce.cielo.com.br";
      process.env.CIELO_QUERY_URL =
        "https://apiquerysandbox.cieloecommerce.cielo.com.br";

      const payload = JSON.stringify({
        PaymentId: "00000000-0000-4000-8000-ffffffffffff",
        ChangeType: 1,
      });

      try {
        for (let i = 0; i < 60; i += 1) {
          const req = new NextRequest(
            "http://localhost:3000/api/webhooks/cielo",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-forwarded-for": "203.0.113.42",
              },
              body: payload,
            },
          );
          const res = await cieloWebhookPost(req);
          expect(res.status).toBe(200);
        }

        // 61st request from same IP -> 429 Too Many Requests
        const blockedReq = new NextRequest(
          "http://localhost:3000/api/webhooks/cielo",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "203.0.113.42",
            },
            body: payload,
          },
        );
        const blockedRes = await cieloWebhookPost(blockedReq);
        expect(blockedRes.status).toBe(429);
        expect(blockedRes.headers.get("retry-after")).toBeTruthy();

        // Different IP is unaffected
        const otherIpReq = new NextRequest(
          "http://localhost:3000/api/webhooks/cielo",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": "203.0.113.99",
            },
            body: payload,
          },
        );
        const otherRes = await cieloWebhookPost(otherIpReq);
        expect(otherRes.status).toBe(200);
      } finally {
        for (const [k, v] of Object.entries(prevEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });

    it("Integration: expired Cielo Pix turns EXPIRED without webhook; duplicate notification is no-op; createPix is idempotent", async () => {
      const admin = makeAdmin();
      const clock = createAdvancingClock("2026-12-05T12:00:00.000Z");
      const seeded = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 1990,
        provider: "cielo",
      });

      const provider = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });

      const key = `order:${seeded.order.id}:pix:1`;
      const p1 = await createPixPayment(
        admin,
        { orderId: seeded.order.id, idempotencyKey: key },
        { db: ctx.appDb, clock, providers: { cielo: provider } },
      );
      const p2 = await createPixPayment(
        admin,
        { orderId: seeded.order.id, idempotencyKey: key },
        { db: ctx.appDb, clock, providers: { cielo: provider } },
      );
      expect(isOk(p1) && isOk(p2)).toBe(true);
      if (!isOk(p1) || !isOk(p2)) return;
      expect(p2.value.id).toBe(p1.value.id);
      expect(p2.value.providerRef).toBe(p1.value.providerRef);

      // Direct provider idempotency check (same idempotencyKey reuses existing Cielo sale via Query API)
      const directRetry = await provider.createPix({
        orderId: seeded.order.id,
        orderNumber: seeded.order.number,
        amountCents: 1990,
        idempotencyKey: key,
        expiresAt: new Date("2026-12-05T12:30:00.000Z"),
      });
      expect(directRetry.providerRef).toBe(p1.value.providerRef);
      const postSales = mockCielo.requests.filter(
        (r) => r.server === "api" && r.method === "POST" && r.url === "/1/sales",
      );
      expect(postSales).toHaveLength(1);

      // Duplicate notification at the same instant is deduplicated
      const notif = mockCielo.buildNotification(p1.value.providerRef, 1);
      const h1 = await handleProviderEvent(
        "cielo",
        notif.rawBody,
        notif.headers,
        { db: ctx.appDb, clock, providers: { cielo: provider } },
      );
      const h2 = await handleProviderEvent(
        "cielo",
        notif.rawBody,
        notif.headers,
        { db: ctx.appDb, clock, providers: { cielo: provider } },
      );
      expect(isOk(h1) && !h1.value.duplicate).toBe(true);
      expect(isOk(h2) && h2.value.duplicate).toBe(true);

      // Advance clock past 30 min Pix TTL -> expires after provider confirms PENDING
      clock.advanceMs(31 * 60_000);
      const expired = await runExpirePixPaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { cielo: provider },
      });
      expect(expired.expiredCount).toBe(1);
      expect(expired.paymentIds).toContain(p1.value.id);

      const [expiredRow] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, p1.value.id));
      expect(expiredRow?.status).toBe("EXPIRED");
    });
  },
);
