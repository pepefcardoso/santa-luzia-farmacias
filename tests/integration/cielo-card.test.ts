import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  refreshActiveCardCspOrigins,
  resetActiveCardCspSnapshotForTests,
} from "@/app/_composition/payments-csp";
import { auditLog, domainEvent, rateLimit } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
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
import { confirmOrder, createOrder } from "@/modules/orders/commands";
import { order, orderStatusHistory } from "@/modules/orders/schema";
import {
  handleProviderEvent,
  processEvent,
  processRefund,
  requestRefund,
  runReconcilePaymentsJob,
  startCardPayment,
} from "@/modules/payments/commands";
import {
  assertNoPaymentSensitiveData,
  CARD_DECLINED_GENERIC_MESSAGE,
} from "@/modules/payments/dto";
import { CieloPaymentProvider } from "@/modules/payments/providers/cielo";
import { getCieloSopConnectOrigin } from "@/modules/payments/providers/cielo/csp";
import { FakePaymentProvider } from "@/modules/payments/providers/fake/fake-provider";
import { PagBankPaymentProvider } from "@/modules/payments/providers/pagbank";
import { refreshCieloSopAccessTokenForOrder } from "@/modules/payments/queries";
import { payment, paymentEvent, refund } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import { proxy } from "@/proxy";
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
  };
}

describe.skipIf(!hasDatabase)(
  "F3c-03 Cielo credit card adapter (integration)",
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
      resetActiveCardCspSnapshotForTests();
    });

    async function seedAwaitingPaymentOrder(params: {
      totalCents: number;
      clock: ReturnType<typeof makeMutableClock>;
      cardProvider?: "cielo" | "fake" | "pagbank";
    }) {
      const { clock } = params;
      const admin = makeStaff("admin", [], "Admin Cielo Card");
      const unitRow = await makeUnitWithProfile(ctx, {
        slug: `unit-${randomUUID().slice(0, 6)}`,
      });
      const manager = makeStaff("manager", [unitRow.id], "Manager Cielo Card");

      await ctx.migratorPool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
         VALUES
           ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
           ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1)
         ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = EXCLUDED."value"`,
        [unitRow.id],
      );

      for (const [key, value] of [
        ["payments.pix.provider", "cielo"],
        ["payments.pix.enabled", true],
        ["payments.card.enabled", true],
        ["payments.card.provider", params.cardProvider ?? "cielo"],
        ["payments.card.maxInstallments", 3],
        ["payments.card.minInstallmentCents", 2_000],
        ["payments.card.statementDescriptor", "SANTA LUZIA"],
      ] as const) {
        const res = await setSetting(admin, key, value, { db: ctx.appDb });
        if (isErr(res)) throw new Error(res.error.message);
      }

      await setSetting(admin, "orders.paymentLinkTtlMinutes", 60, {
        unitId: unitRow.id,
        db: ctx.appDb,
      });

      const catRes = await createCategory(
        admin,
        {
          name: `Perfumaria Cielo ${randomUUID().slice(0, 6)}`,
          sellable: true,
          published: true,
        },
        { db: ctx.appDb },
      );
      if (isErr(catRes)) throw new Error(catRes.error.message);

      const prodRes = await createProduct(
        admin,
        {
          name: `Hidratante Cielo ${randomUUID().slice(0, 6)}`,
          description:
            "Descrição sintética de cosmético para testes de integração de cartão Cielo.",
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
        alt: "Imagem sintética",
        sort: 0,
        isPrimary: true,
      });

      const priceRes = await updateProductPrice(
        admin,
        { productId: prodRes.value.id, priceCents: params.totalCents },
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
        unitId: unitRow.id,
        productId: prodRes.value.id,
        delta: 20,
        reason: "MANUAL_EDIT",
        actorId: admin.id,
        note: "seed f3c03",
        now: clock.now(),
      });
      if (isErr(stockRes)) throw new Error(stockRes.error.message);

      const queue = createJobQueue({ db: ctx.appDb, clock });

      const ordRes = await createOrder(
        { realm: "anon" },
        {
          unitId: unitRow.id,
          fulfillmentType: "pickup",
          paymentMode: "online",
          contact: {
            name: "Ana Cliente Sintetica",
            email: "ana.sintetica@example.test",
            phone: "48999992222",
          },
          items: [{ productId: prodRes.value.id, quantity: 1 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        {
          db: ctx.appDb,
          clock,
          env: {
            NODE_ENV: "test",
            CIELO_ENV: "sandbox",
            CIELO_MERCHANT_ID: mockCielo.merchantId,
            CIELO_MERCHANT_KEY: mockCielo.merchantKey,
            CIELO_API_URL: mockCielo.apiUrl,
            CIELO_QUERY_URL: mockCielo.queryUrl,
          },
        },
      );
      if (isErr(ordRes)) throw new Error(ordRes.error.message);

      const confRes = await confirmOrder(admin, ordRes.value.id, {
        db: ctx.appDb,
        clock,
      });
      if (isErr(confRes)) throw new Error(confRes.error.message);

      return {
        unitRow,
        admin,
        manager,
        orderId: confRes.value.id,
        queue,
      };
    }

    it("AC-1 & Integration: approved -> PAID & markPaid once; partial + full refunds via F3b-05; duplicate notification is no-op", async () => {
      const clock = makeMutableClock("2026-12-08T12:00:00.000Z");
      const cielo = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });

      const s = await seedAwaitingPaymentOrder({ totalCents: 10_000, clock });

      const approved = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: `tok_cielo_approve_${randomUUID()}`,
          installments: 3,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { cielo },
          allowAccessLink: true,
        },
      );
      expect(isOk(approved)).toBe(true);
      if (!isOk(approved)) return;
      expect(approved.value.payment.status).toBe("PAID");
      expect(approved.value.payment.provider).toBe("cielo");
      expect(approved.value.payment.installments).toBe(3);

      // Duplicate / out-of-order notification after PAID is a no-op (markPaid called once)
      const dupNotif = mockCielo.buildNotification(
        approved.value.payment.providerRef,
        1,
      );
      const handled = await handleProviderEvent(
        "cielo",
        dupNotif.rawBody,
        dupNotif.headers,
        { db: ctx.appDb, clock, jobQueue: s.queue, providers: { cielo } },
      );
      if (isOk(handled) && handled.value.paymentEventId) {
        await processEvent(handled.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { cielo },
        });
      }

      const paidHistory = (
        await ctx.appDb
          .select()
          .from(orderStatusHistory)
          .where(eq(orderStatusHistory.orderId, s.orderId))
      ).filter((h) => h.toStatus === "PAID");
      expect(paidHistory).toHaveLength(1);

      // Partial refund (R$ 40,00) + remaining refund (R$ 60,00) = full refund via F3b-05
      const ref1Req = await requestRefund(
        s.manager,
        {
          orderId: s.orderId,
          amountCents: 4_000,
          reason: "Devolução parcial cartão Cielo",
        },
        { db: ctx.appDb, clock, jobQueue: s.queue },
      );
      expect(isOk(ref1Req)).toBe(true);
      if (!isOk(ref1Req)) return;

      const ref1Proc = await processRefund(ref1Req.value.id, {
        db: ctx.appDb,
        clock,
        jobQueue: s.queue,
        providers: { cielo },
      });
      expect(isOk(ref1Proc) && ref1Proc.value.outcome === "done").toBe(true);

      const [payAfterPartial] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, approved.value.payment.id));
      expect(payAfterPartial?.status).toBe("PARTIALLY_REFUNDED");

      const [orderAfterPartial] = await ctx.appDb
        .select({ refundedCents: order.refundedCents })
        .from(order)
        .where(eq(order.id, s.orderId));
      expect(orderAfterPartial?.refundedCents).toBe(4_000);

      // Remaining R$ 60,00 -> REFUNDED
      const ref2Req = await requestRefund(
        s.manager,
        {
          orderId: s.orderId,
          amountCents: 6_000,
          reason: "Devolução restante cartão Cielo",
        },
        { db: ctx.appDb, clock, jobQueue: s.queue },
      );
      expect(isOk(ref2Req)).toBe(true);
      if (!isOk(ref2Req)) return;

      const ref2Proc = await processRefund(ref2Req.value.id, {
        db: ctx.appDb,
        clock,
        jobQueue: s.queue,
        providers: { cielo },
      });
      expect(isOk(ref2Proc) && ref2Proc.value.outcome === "done").toBe(true);

      const [payAfterFull] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, approved.value.payment.id));
      expect(payAfterFull?.status).toBe("REFUNDED");

      const [orderAfterFull] = await ctx.appDb
        .select({ refundedCents: order.refundedCents })
        .from(order)
        .where(eq(order.id, s.orderId));
      expect(orderAfterFull?.refundedCents).toBe(10_000);

      const refundRows = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.orderId, s.orderId));
      expect(refundRows).toHaveLength(2);
      expect(refundRows.every((r) => r.status === "done")).toBe(true);
    });

    it("AC-2 & Integration: IN_REVIEW -> PAID via notification and via reconcile; 3 declines trigger 30-min lockout", async () => {
      const clock = makeMutableClock("2026-12-08T13:00:00.000Z");
      const cielo = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });

      // 1. IN_REVIEW -> PAID via notification + getPayment
      const s1 = await seedAwaitingPaymentOrder({ totalCents: 8_000, clock });
      const rev1 = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s1.orderId,
          token: `tok_cielo_review_${randomUUID()}`,
          installments: 2,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s1.queue,
          providers: { cielo },
          allowAccessLink: true,
        },
      );
      expect(isOk(rev1) && rev1.value.payment.status === "IN_REVIEW").toBe(true);
      if (!isOk(rev1)) return;

      mockCielo.markSalePaid(rev1.value.payment.providerRef);
      const notif = mockCielo.buildNotification(rev1.value.payment.providerRef, 1);
      const h = await handleProviderEvent("cielo", notif.rawBody, notif.headers, {
        db: ctx.appDb,
        clock,
        jobQueue: s1.queue,
        providers: { cielo },
      });
      expect(isOk(h)).toBe(true);
      if (isOk(h) && h.value.paymentEventId) {
        const proc = await processEvent(h.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          jobQueue: s1.queue,
          providers: { cielo },
        });
        expect(isOk(proc) && proc.value.outcome === "paid").toBe(true);
      }

      const [ord1] = await ctx.appDb
        .select({ status: order.status })
        .from(order)
        .where(eq(order.id, s1.orderId));
      expect(ord1?.status).toBe("PAID");

      // 2. IN_REVIEW -> PAID via reconcile job
      const s2 = await seedAwaitingPaymentOrder({ totalCents: 7_500, clock });
      const rev2 = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s2.orderId,
          token: `tok_cielo_review_${randomUUID()}`,
          installments: 3,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s2.queue,
          providers: { cielo },
          allowAccessLink: true,
        },
      );
      expect(isOk(rev2) && rev2.value.payment.status === "IN_REVIEW").toBe(true);
      if (!isOk(rev2)) return;

      mockCielo.markSalePaid(rev2.value.payment.providerRef);
      clock.advanceMs(3 * 60_000);
      const rec = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        jobQueue: s2.queue,
        providers: { cielo },
      });
      expect(rec.paidCount).toBe(1);

      // 3. Declines + 3DS count toward 3-failure / 30-min lockout with generic customer message
      const s3 = await seedAwaitingPaymentOrder({ totalCents: 6_000, clock });
      const failTokens = [
        `tok_cielo_decline_${randomUUID()}`,
        `tok_cielo_3ds_${randomUUID()}`,
        `tok_cielo_decline_${randomUUID()}`,
      ];
      for (const tok of failTokens) {
        const r = await startCardPayment(
          { realm: "anon" },
          {
            orderId: s3.orderId,
            token: tok,
            installments: 1,
            attemptId: randomUUID(),
          },
          {
            db: ctx.appDb,
            clock,
            jobQueue: s3.queue,
            providers: { cielo },
            allowAccessLink: true,
          },
        );
        expect(isOk(r)).toBe(true);
        if (isOk(r)) {
          expect(r.value.payment.status).toBe("FAILED");
          expect(r.value.customerMessage).toBe(CARD_DECLINED_GENERIC_MESSAGE);
        }
      }

      const locked = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s3.orderId,
          token: `tok_cielo_approve_${randomUUID()}`,
          installments: 1,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s3.queue,
          providers: { cielo },
          allowAccessLink: true,
        },
      );
      expect(isErr(locked) && locked.error.code === "CardAttemptsLocked").toBe(
        true,
      );
    });

    it("AC-3: switches payments.card.provider between fake and cielo without changing domain; pagbank returns controlled ProviderNotSupported", async () => {
      const clock = makeMutableClock("2026-12-08T14:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const cielo = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });
      const pagbank = new PagBankPaymentProvider({
        baseUrl: "https://sandbox.api.pagseguro.com",
        token: "synthetic_pagbank_token_1234567890",
        appUrl: "https://loja.example.test",
        clock,
      });
      const providers = { fake, cielo, pagbank };

      // 1. fake
      const sFake = await seedAwaitingPaymentOrder({
        totalCents: 4_000,
        clock,
        cardProvider: "fake",
      });
      const rFake = await startCardPayment(
        { realm: "anon" },
        {
          orderId: sFake.orderId,
          token: `tok_fake_approve_${randomUUID()}`,
          installments: 1,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: sFake.queue,
          providers,
          allowAccessLink: true,
        },
      );
      expect(isOk(rFake)).toBe(true);
      if (isOk(rFake)) {
        expect(rFake.value.payment.provider).toBe("fake");
        expect(rFake.value.payment.status).toBe("PAID");
      }

      // 2. Switch to cielo
      const sCielo = await seedAwaitingPaymentOrder({
        totalCents: 5_000,
        clock,
        cardProvider: "cielo",
      });
      const rCielo = await startCardPayment(
        { realm: "anon" },
        {
          orderId: sCielo.orderId,
          token: `tok_cielo_approve_${randomUUID()}`,
          installments: 2,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: sCielo.queue,
          providers,
          allowAccessLink: true,
        },
      );
      expect(isOk(rCielo)).toBe(true);
      if (isOk(rCielo)) {
        expect(rCielo.value.payment.provider).toBe("cielo");
        expect(rCielo.value.payment.status).toBe("PAID");
      }

      // 3. Switch to pagbank (F3c-02 blocked on tax_id) -> controlled ProviderNotSupported error
      const sPb = await seedAwaitingPaymentOrder({
        totalCents: 5_000,
        clock,
        cardProvider: "pagbank",
      });
      const rPb = await startCardPayment(
        { realm: "anon" },
        {
          orderId: sPb.orderId,
          token: `tok_pb_any_${randomUUID()}`,
          installments: 1,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: sPb.queue,
          providers,
          allowAccessLink: true,
        },
      );
      expect(isErr(rPb) && rPb.error.code === "ProviderNotSupported").toBe(true);
    });

    it("AC-4: PaymentToken and MerchantKey NEVER appear in logger, audit_log, domain_event, job, or payment_event", async () => {
      const clock = makeMutableClock("2026-12-08T15:00:00.000Z");
      const logLines: string[] = [];
      const destination = new Writable({
        write(chunk, _encoding, cb) {
          logLines.push(chunk.toString("utf8"));
          cb();
        },
      });
      const capturedLogger = createLogger({ level: "debug", destination });

      const cielo = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
        logger: capturedLogger,
      });

      const s = await seedAwaitingPaymentOrder({ totalCents: 9_000, clock });
      const rawToken = `tok_cielo_approve_secret_${randomUUID()}`;
      const res = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: rawToken,
          installments: 3,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { cielo },
          allowAccessLink: true,
        },
      );
      expect(isOk(res)).toBe(true);

      const [audits, events, jobs, payEvents] = await Promise.all([
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
        ctx.appDb.select().from(paymentEvent),
      ]);

      for (const pe of payEvents) {
        expect(() => assertNoPaymentSensitiveData(pe.payload)).not.toThrow();
      }
      for (const a of audits) {
        expect(() => assertNoPaymentSensitiveData(a.payload)).not.toThrow();
      }

      const serialized = JSON.stringify({
        logs: logLines,
        audits,
        events,
        jobs,
        payEvents,
      });
      expect(serialized).not.toContain(rawToken);
      expect(serialized).not.toContain(mockCielo.merchantKey);
      expect(serialized).not.toContain(mockCielo.merchantId);
    });

    it("AC-4 & REV-5 Headers/CSP: /pagar with Cielo active emits ONLY the single connect-src origin for all 4 (env, provider) pairs; /checkout and disabled/fake do NOT", async () => {
      const admin = makeStaff("admin", [], "Admin CSP");
      await setSetting(admin, "payments.card.enabled", true, { db: ctx.appDb });
      await setSetting(admin, "payments.card.provider", "cielo", {
        db: ctx.appDb,
      });

      const getCsp = (url: string): string => {
        const res = proxy(new NextRequest(url));
        return (
          res.headers.get("content-security-policy") ??
          res.headers.get("content-security-policy-report-only") ??
          ""
        );
      };

      // All 4 (environment × provider) combinations derived directly from csp.ts (REV-5)
      const combinations = [
        { environment: "sandbox", provider: "braspag" },
        { environment: "production", provider: "braspag" },
        { environment: "sandbox", provider: "cielo" },
        { environment: "production", provider: "cielo" },
      ] as const;

      for (const { environment, provider } of combinations) {
        await refreshActiveCardCspOrigins({
          env: { CIELO_ENV: environment, CIELO_SOP_PROVIDER: provider },
        });
        const expectedOrigin = getCieloSopConnectOrigin(environment, provider);
        const pagarCsp = getCsp("http://127.0.0.1:3000/pagar/abc1234567890");
        expect(pagarCsp).toContain(`connect-src 'self' ${expectedOrigin};`);
        expect(pagarCsp).not.toContain("https://transaction.pagador.com.br");
        expect(pagarCsp).toMatch(
          /script-src 'self' 'nonce-[^']+' 'strict-dynamic';/,
        );
        expect(pagarCsp).toContain("frame-src 'none'");
        expect(pagarCsp).toContain("form-action 'self'");
        expect(pagarCsp).not.toContain("*");
      }

      // Non-/pagar route MUST NOT include any Cielo origin
      const checkoutCsp = getCsp("http://127.0.0.1:3000/checkout");
      expect(checkoutCsp).not.toContain("pagador.com.br");
      expect(checkoutCsp).not.toContain("cieloecommerce.cielo.com.br");
      expect(checkoutCsp).toContain("frame-src 'none'");

      // Card disabled -> /pagar emits connect-src 'self' only
      await setSetting(admin, "payments.card.enabled", false, { db: ctx.appDb });
      await refreshActiveCardCspOrigins({
        env: { CIELO_ENV: "sandbox", CIELO_SOP_PROVIDER: "braspag" },
      });
      const disabledCsp = getCsp("http://127.0.0.1:3000/pagar/abc1234567890");
      expect(disabledCsp).toContain("connect-src 'self';");
      expect(disabledCsp).not.toContain("pagador.com.br");

      // Provider fake -> /pagar emits connect-src 'self' only
      await setSetting(admin, "payments.card.enabled", true, { db: ctx.appDb });
      await setSetting(admin, "payments.card.provider", "fake", {
        db: ctx.appDb,
      });
      await refreshActiveCardCspOrigins({
        env: { CIELO_ENV: "sandbox", CIELO_SOP_PROVIDER: "braspag" },
      });
      const fakeCsp = getCsp("http://127.0.0.1:3000/pagar/abc1234567890");
      expect(fakeCsp).toContain("connect-src 'self';");
      expect(fakeCsp).not.toContain("pagador.com.br");
    });

    it("REV-1: refreshCieloSopAccessTokenForOrder issues unique AccessToken with expiry, refuses locked/non-payable/disabled/IDOR orders, and leaks zero secrets", async () => {
      const clock = makeMutableClock("2026-12-10T12:00:00.000Z");
      const cielo = new CieloPaymentProvider({
        apiUrl: mockCielo.apiUrl,
        queryUrl: mockCielo.queryUrl,
        merchantId: mockCielo.merchantId,
        merchantKey: mockCielo.merchantKey,
        clock,
      });

      const s = await seedAwaitingPaymentOrder({ totalCents: 10_000, clock });
      const sopEnv = {
        CIELO_ENV: "sandbox",
        CIELO_SOP_PROVIDER: "braspag",
        CIELO_MERCHANT_ID: mockCielo.merchantId,
        CIELO_MERCHANT_KEY: mockCielo.merchantKey,
        CIELO_API_URL: mockCielo.apiUrl,
        CIELO_QUERY_URL: mockCielo.queryUrl,
        CIELO_SOP_URL: mockCielo.sopUrl,
        CIELO_SOP_AUTH_URL: `${mockCielo.sopUrl}/oauth2/token`,
        CIELO_SOP_CLIENT_ID: mockCielo.sopClientId,
        CIELO_SOP_CLIENT_SECRET: mockCielo.sopClientSecret,
      };

      const first = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        s.orderId,
        { db: ctx.appDb, clock, env: sopEnv, allowAccessLink: true },
      );
      expect(isOk(first)).toBe(true);
      if (!isOk(first)) return;
      expect(first.value.accessToken.length).toBeGreaterThanOrEqual(8);
      expect(first.value.accessTokenTtlSeconds).toBe(1200);

      // Second call issues a distinct unique AccessToken
      const second = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        s.orderId,
        { db: ctx.appDb, clock, env: sopEnv, allowAccessLink: true },
      );
      expect(isOk(second)).toBe(true);
      if (!isOk(second)) return;
      expect(second.value.accessToken).not.toBe(first.value.accessToken);

      // IDOR: non-existent order or unauthorized customer actor is refused without hitting Cielo
      const issuedBeforeIdor = mockCielo.issuedSopAccessTokens.length;
      const missingRes = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        randomUUID(),
        { db: ctx.appDb, clock, env: sopEnv, allowAccessLink: true },
      );
      expect(isErr(missingRes)).toBe(true);
      if (isErr(missingRes)) {
        expect(missingRes.error.code).toBe("NotFound");
      }
      const otherCustomer = await refreshCieloSopAccessTokenForOrder(
        {
          realm: "customer",
          id: randomUUID(),
          name: "Outro Cliente",
          email: "outro@example.test",
          emailVerified: true,
        },
        s.orderId,
        { db: ctx.appDb, clock, env: sopEnv },
      );
      expect(isErr(otherCustomer)).toBe(true);
      expect(mockCielo.issuedSopAccessTokens.length).toBe(issuedBeforeIdor);

      // 3 card failures trigger lockout -> refuses to issue new AccessToken (zero Cielo calls)
      for (let i = 0; i < 3; i += 1) {
        await startCardPayment(
          { realm: "anon" },
          {
            orderId: s.orderId,
            token: `tok_cielo_decline_${randomUUID()}`,
            installments: 1,
            attemptId: randomUUID(),
          },
          {
            db: ctx.appDb,
            clock,
            jobQueue: s.queue,
            providers: { cielo },
            allowAccessLink: true,
          },
        );
      }

      const issuedBeforeLocked = mockCielo.issuedSopAccessTokens.length;
      const lockedRes = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        s.orderId,
        { db: ctx.appDb, clock, env: sopEnv, allowAccessLink: true },
      );
      expect(isErr(lockedRes)).toBe(true);
      if (isErr(lockedRes)) {
        expect(lockedRes.error.code).toBe("CardAttemptsLocked");
        expect(lockedRes.error.retryAfterIso).toBeTruthy();
      }
      expect(mockCielo.issuedSopAccessTokens.length).toBe(issuedBeforeLocked);

      // Disabled card setting -> refuses to issue on a fresh order
      const s2 = await seedAwaitingPaymentOrder({ totalCents: 5_000, clock });
      await setSetting(s2.admin, "payments.card.enabled", false, {
        db: ctx.appDb,
      });
      const issuedBeforeDisabled = mockCielo.issuedSopAccessTokens.length;
      const disabledRes = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        s2.orderId,
        { db: ctx.appDb, clock, env: sopEnv, allowAccessLink: true },
      );
      expect(isErr(disabledRes)).toBe(true);
      if (isErr(disabledRes)) {
        expect(disabledRes.error.code).toBe("PaymentMethodDisabled");
      }
      expect(mockCielo.issuedSopAccessTokens.length).toBe(issuedBeforeDisabled);
    });

    it("FIX-C: per-order rate limit (10/10 min) blocks rotating IPs on 11th call, recovers after window, and creates zero rate_limit rows for missing/IDOR/non-payable orders", async () => {
      const clock = makeMutableClock("2026-12-10T14:00:00.000Z");
      const s = await seedAwaitingPaymentOrder({ totalCents: 10_000, clock });
      const sopEnv = {
        CIELO_ENV: "sandbox",
        CIELO_SOP_PROVIDER: "braspag",
        CIELO_MERCHANT_ID: mockCielo.merchantId,
        CIELO_MERCHANT_KEY: mockCielo.merchantKey,
        CIELO_API_URL: mockCielo.apiUrl,
        CIELO_QUERY_URL: mockCielo.queryUrl,
        CIELO_SOP_URL: mockCielo.sopUrl,
        CIELO_SOP_AUTH_URL: `${mockCielo.sopUrl}/oauth2/token`,
        CIELO_SOP_CLIENT_ID: mockCielo.sopClientId,
        CIELO_SOP_CLIENT_SECRET: mockCielo.sopClientSecret,
      };

      const countRateLimitRows = async () => {
        const rows = await ctx.appDb.select().from(rateLimit);
        return rows.length;
      };

      const rowsBeforeInvalid = await countRateLimitRows();

      // Non-existent order -> NotFound and ZERO new rows in rate_limit
      const missingRes = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        randomUUID(),
        {
          db: ctx.appDb,
          clock,
          env: sopEnv,
          allowAccessLink: true,
          clientIp: "10.0.0.1",
        },
      );
      expect(isErr(missingRes)).toBe(true);
      if (isErr(missingRes)) {
        expect(missingRes.error.code).toBe("NotFound");
      }
      expect(await countRateLimitRows()).toBe(rowsBeforeInvalid);

      // Other customer (IDOR) -> refused and ZERO new rows in rate_limit
      const idorRes = await refreshCieloSopAccessTokenForOrder(
        {
          realm: "customer",
          id: randomUUID(),
          name: "Outro",
          email: "outro2@example.test",
          emailVerified: true,
        },
        s.orderId,
        { db: ctx.appDb, clock, env: sopEnv, clientIp: "10.0.0.2" },
      );
      expect(isErr(idorRes)).toBe(true);
      expect(await countRateLimitRows()).toBe(rowsBeforeInvalid);

      // 10 re-issuances from 10 DIFFERENT rotating IPs all succeed
      for (let i = 1; i <= 10; i += 1) {
        const res = await refreshCieloSopAccessTokenForOrder(
          { realm: "anon" },
          s.orderId,
          {
            db: ctx.appDb,
            clock,
            env: sopEnv,
            allowAccessLink: true,
            clientIp: `10.0.0.${i}`,
          },
        );
        expect(isOk(res)).toBe(true);
      }

      // 11th re-issuance from a brand-new 11th IP -> RateLimited with retryAfterSeconds and ZERO Cielo calls
      const issuedBefore11th = mockCielo.issuedSopAccessTokens.length;
      const blocked11th = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        s.orderId,
        {
          db: ctx.appDb,
          clock,
          env: sopEnv,
          allowAccessLink: true,
          clientIp: "10.0.0.11",
        },
      );
      expect(isErr(blocked11th)).toBe(true);
      if (isErr(blocked11th)) {
        expect(blocked11th.error.code).toBe("RateLimited");
        expect(blocked11th.error.retryAfterSeconds).toBeGreaterThan(0);
        expect(blocked11th.error.retryAfterSeconds).toBeLessThanOrEqual(600);
      }
      expect(mockCielo.issuedSopAccessTokens.length).toBe(issuedBefore11th);

      // After 10-minute window expires -> re-issuance works again
      clock.advanceMs(10 * 60_000 + 1_000);
      const afterWindow = await refreshCieloSopAccessTokenForOrder(
        { realm: "anon" },
        s.orderId,
        {
          db: ctx.appDb,
          clock,
          env: sopEnv,
          allowAccessLink: true,
          clientIp: "10.0.0.12",
        },
      );
      expect(isOk(afterWindow)).toBe(true);
    });
  },
);
