import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, domainEvent } from "@/lib/db/schema";
import {
  refreshActiveCardCspOrigins,
  resetActiveCardCspSnapshotForTests,
} from "@/app/_composition/payments-csp";
import { isErr, isOk } from "@/lib/result";
import type { CspExtraOrigins } from "@/lib/security-headers";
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
import {
  confirmOrder,
  createOrder,
} from "@/modules/orders/commands";
import { runExpireReservationsJob } from "@/modules/orders/lifecycle";
import { order } from "@/modules/orders/schema";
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
import { FakePaymentProvider } from "@/modules/payments/providers/fake/fake-provider";
import {
  getCardLockoutState,
  getPaymentStatus,
} from "@/modules/payments/queries";
import { payment, paymentEvent, refund } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import { proxy } from "@/proxy";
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
  "F3c-01 Credit card payment flow (integration)",
  () => {
    let ctx: IntegrationDbContext;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    }, 30_000);

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    async function seedAwaitingPaymentOrder(params: {
      totalCents: number;
      clock: ReturnType<typeof makeMutableClock>;
    }) {
      const { clock } = params;
      const admin = makeStaff("admin", [], "Admin Card");
      const unitRow = await makeUnitWithProfile(ctx, {
        slug: `unit-${randomUUID().slice(0, 6)}`,
      });
      const manager = makeStaff("manager", [unitRow.id], "Manager Card");

      await ctx.migratorPool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
         VALUES
           ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
           ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1)
         ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = EXCLUDED."value"`,
        [unitRow.id],
      );
      for (const [key, value] of [
        ["payments.pix.provider", "fake"],
        ["payments.pix.enabled", true],
        ["payments.card.enabled", true],
        ["payments.card.provider", "fake"],
        ["payments.card.maxInstallments", 3],
        ["payments.card.minInstallmentCents", 2_000],
      ] as const) {
        const res = await setSetting(admin, key, value, { db: ctx.appDb });
        if (isErr(res)) throw new Error(res.error.message);
      }
      await setSetting(admin, "orders.paymentLinkTtlMinutes", 60, {
        unitId: unitRow.id,
        db: ctx.appDb,
      });
      await setSetting(admin, "orders.notifyEmails", ["gerencia@santaluzia.test"], {
        unitId: unitRow.id,
        db: ctx.appDb,
      });

      const catRes = await createCategory(
        admin,
        {
          name: `Cosmeticos ${randomUUID().slice(0, 6)}`,
          sellable: true,
          published: true,
        },
        { db: ctx.appDb },
      );
      if (isErr(catRes)) throw new Error(catRes.error.message);

      const prodRes = await createProduct(
        admin,
        {
          name: `Protetor Teste ${randomUUID().slice(0, 6)}`,
          description:
            "DescriÃ§Ã£o sintÃ©tica de produto de cosmÃ©tico com mais de trinta caracteres para testes.",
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
        alt: "Foto sintÃ©tica",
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
        note: "seed f3c01",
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
            name: "Maria Cliente Sintetica",
            email: "maria.sintetica@example.test",
            phone: "48999991111",
          },
          items: [{ productId: prodRes.value.id, quantity: 1 }],
          idempotencyKey: `idem-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, env: { NODE_ENV: "test" } },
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

    it("AC-3: approved -> PAID & markPaid once; declined -> generic message; 3DS -> FAILED; IN_REVIEW -> PAID via webhook and via reconcile; refund works", async () => {
      const clock = makeMutableClock("2026-12-05T14:00:00.000Z");
      const fake = new FakePaymentProvider({
        webhookSecret: "int-card-secret-32-chars-minimum!",
        clock,
      });

      // 1. Approved -> PAID + markPaid + refund
      const s1 = await seedAwaitingPaymentOrder({ totalCents: 10_000, clock });
      const rawApproveToken = `tok_fake_approve_${randomUUID()}`;
      const approved = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s1.orderId,
          token: rawApproveToken,
          installments: 3,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s1.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(approved)).toBe(true);
      if (!isOk(approved)) return;
      expect(approved.value.payment.status).toBe("PAID");
      expect(approved.value.payment.method).toBe("credit_card");
      expect(approved.value.payment.installments).toBe(3);
      expect(approved.value.payment.amountCents).toBe(10_000);
      expect(approved.value.customerMessage).toBeNull();

      const [orderRow1] = await ctx.appDb
        .select({ status: order.status, paidAt: order.paidAt })
        .from(order)
        .where(eq(order.id, s1.orderId));
      expect(orderRow1?.status).toBe("PAID");
      expect(orderRow1?.paidAt).not.toBeNull();

      // Reuses F3b-05 refund flow on card payment
      const refReq = await requestRefund(
        s1.manager,
        {
          orderId: s1.orderId,
          amountCents: 10_000,
          reason: "DevoluÃ§Ã£o teste cartÃ£o",
        },
        { db: ctx.appDb, clock, jobQueue: s1.queue },
      );
      expect(isOk(refReq)).toBe(true);
      if (isOk(refReq)) {
        const refProc = await processRefund(refReq.value.id, {
          db: ctx.appDb,
          clock,
          jobQueue: s1.queue,
          providers: { fake },
        });
        expect(isOk(refProc)).toBe(true);
        if (isOk(refProc)) {
          expect(refProc.value.outcome).toBe("done");
        }
      }

      // 2. Declined + 3DS -> generic message, internal failureCode saved, order remains AWAITING_PAYMENT
      const s2 = await seedAwaitingPaymentOrder({ totalCents: 6_000, clock });
      const rawDeclineToken = `tok_fake_decline_${randomUUID()}`;
      const declined = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s2.orderId,
          token: rawDeclineToken,
          installments: 2,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s2.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(declined)).toBe(true);
      if (!isOk(declined)) return;
      expect(declined.value.payment.status).toBe("FAILED");
      expect(declined.value.payment.failureCode).toBe("card_declined");
      expect(declined.value.customerMessage).toBe(CARD_DECLINED_GENERIC_MESSAGE);

      const raw3dsToken = `tok_fake_3ds_${randomUUID()}`;
      const authReq = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s2.orderId,
          token: raw3dsToken,
          installments: 1,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s2.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(authReq)).toBe(true);
      if (!isOk(authReq)) return;
      expect(authReq.value.payment.status).toBe("FAILED");
      expect(authReq.value.payment.failureCode).toBe("authentication_required");
      expect(authReq.value.customerMessage).toBe(CARD_DECLINED_GENERIC_MESSAGE);

      // 3. IN_REVIEW -> PAID via webhook event
      const s3 = await seedAwaitingPaymentOrder({ totalCents: 8_000, clock });
      const rawReviewToken1 = `tok_fake_review_${randomUUID()}`;
      const review1 = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s3.orderId,
          token: rawReviewToken1,
          installments: 2,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s3.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(review1)).toBe(true);
      if (!isOk(review1)) return;
      expect(review1.value.payment.status).toBe("IN_REVIEW");

      const [order3Before] = await ctx.appDb
        .select({ status: order.status })
        .from(order)
        .where(eq(order.id, s3.orderId));
      expect(order3Before?.status).toBe("AWAITING_PAYMENT");

      fake.simulatePaid(review1.value.payment.providerRef);
      const env = fake.buildSignedWebhook({
        providerRef: review1.value.payment.providerRef,
        status: "PAID",
      });
      const handled = await handleProviderEvent("fake", env.rawBody, env.headers, {
        db: ctx.appDb,
        clock,
        jobQueue: s3.queue,
        providers: { fake },
      });
      expect(isOk(handled)).toBe(true);
      if (isOk(handled) && handled.value.paymentEventId) {
        const proc = await processEvent(handled.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          jobQueue: s3.queue,
          providers: { fake },
        });
        expect(isOk(proc)).toBe(true);
        if (isOk(proc)) expect(proc.value.outcome).toBe("paid");
      }

      const [order3After] = await ctx.appDb
        .select({ status: order.status })
        .from(order)
        .where(eq(order.id, s3.orderId));
      expect(order3After?.status).toBe("PAID");

      // 4. IN_REVIEW -> PAID via reconcile job (missed webhook)
      const s4 = await seedAwaitingPaymentOrder({ totalCents: 7_500, clock });
      const rawReviewToken2 = `tok_fake_review_${randomUUID()}`;
      const review2 = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s4.orderId,
          token: rawReviewToken2,
          installments: 3,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s4.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(review2)).toBe(true);
      if (!isOk(review2)) return;
      expect(review2.value.payment.status).toBe("IN_REVIEW");

      fake.simulatePaid(review2.value.payment.providerRef);
      clock.advanceMs(3 * 60_000); // > 2 min reconcile threshold
      const rec = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        jobQueue: s4.queue,
        providers: { fake },
      });
      expect(rec.paidCount).toBe(1);

      const statusAfterRec = await getPaymentStatus(
        { realm: "anon" },
        review2.value.payment.id,
        { db: ctx.appDb, allowAccessLink: true },
      );
      expect(isOk(statusAfterRec)).toBe(true);
      if (isOk(statusAfterRec)) {
        expect(statusAfterRec.value.status).toBe("PAID");
      }

      // PII & raw token scan across audit_log, domain_event, job, payment_event
      const allRawTokens = [
        rawApproveToken,
        rawDeclineToken,
        raw3dsToken,
        rawReviewToken1,
        rawReviewToken2,
      ];
      const [audits, events, jobs, payEvents] = await Promise.all([
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
        ctx.appDb.select().from(paymentEvent),
      ]);
      const serialized = JSON.stringify({ audits, events, jobs, payEvents });
      for (const tok of allRawTokens) {
        expect(serialized).not.toContain(tok);
      }
      for (const pe of payEvents) {
        expect(() => assertNoPaymentSensitiveData(pe.payload)).not.toThrow();
      }
      for (const a of audits) {
        expect(() => assertNoPaymentSensitiveData(a.payload)).not.toThrow();
      }
    });

    it("AC-4: 3 failed attempts lock out the 4th for 30 min and unlock after clock advances", async () => {
      const clock = makeMutableClock("2026-12-05T15:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const s = await seedAwaitingPaymentOrder({ totalCents: 6_000, clock });

      // 3 failures (2 declines + 1 3DS)
      const tokens = [
        `tok_fake_decline_${randomUUID()}`,
        `tok_fake_3ds_${randomUUID()}`,
        `tok_fake_decline_${randomUUID()}`,
      ];
      for (let i = 0; i < 3; i += 1) {
        const res = await startCardPayment(
          { realm: "anon" },
          {
            orderId: s.orderId,
            token: tokens[i]!,
            installments: 1,
            attemptId: randomUUID(),
          },
          {
            db: ctx.appDb,
            clock,
            jobQueue: s.queue,
            providers: { fake },
            allowAccessLink: true,
          },
        );
        expect(isOk(res)).toBe(true);
        if (isOk(res)) {
          expect(res.value.payment.status).toBe("FAILED");
          if (i === 2) {
            expect(res.value.lockedUntilIso).toBe("2026-12-05T15:30:00.000Z");
          }
        }
      }

      const lockState = await getCardLockoutState(s.orderId, {
        db: ctx.appDb,
        clock,
      });
      expect(lockState.locked).toBe(true);
      expect(lockState.retryAfterIso).toBe("2026-12-05T15:30:00.000Z");

      // 4th attempt is blocked even with a valid approve token
      const blocked = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: `tok_fake_approve_${randomUUID()}`,
          installments: 1,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isErr(blocked)).toBe(true);
      if (isErr(blocked)) {
        expect(blocked.error.code).toBe("CardAttemptsLocked");
        expect(blocked.error.retryAfterIso).toBe("2026-12-05T15:30:00.000Z");
      }

      // Advance clock 30m + 1s -> unlocked!
      clock.advanceMs(30 * 60_000 + 1_000);
      const afterUnlock = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: `tok_fake_approve_${randomUUID()}`,
          installments: 1,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(afterUnlock)).toBe(true);
      if (isOk(afterUnlock)) {
        expect(afterUnlock.value.payment.status).toBe("PAID");
      }
    });

    it("AC-5: rejects invalid installments (> max or below min) on server and ignores tampered extra fields", async () => {
      const clock = makeMutableClock("2026-12-05T16:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      // Order total R$ 35,00 with minInstallmentCents=2000, maxInstallments=3 -> only 1x is valid
      const s = await seedAwaitingPaymentOrder({ totalCents: 3_500, clock });

      // Below minimum per installment (2x R$ 17,50 < R$ 20,00)
      const belowMin = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: `tok_fake_approve_${randomUUID()}`,
          installments: 2,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isErr(belowMin)).toBe(true);
      if (isErr(belowMin)) {
        expect(belowMin.error.code).toBe("InvalidInstallments");
      }

      // Above maxInstallments (4 > 3)
      const aboveMax = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: `tok_fake_approve_${randomUUID()}`,
          installments: 4,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isErr(aboveMax)).toBe(true);
      if (isErr(aboveMax)) {
        expect(aboveMax.error.code).toBe("InvalidInstallments");
      }

      // Tampered total field rejected by strict Zod schema
      const tampered = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: `tok_fake_approve_${randomUUID()}`,
          installments: 1,
          attemptId: randomUUID(),
          totalCents: 100,
        } as unknown as Parameters<typeof startCardPayment>[1],
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isErr(tampered)).toBe(true);
      if (isErr(tampered)) {
        expect(tampered.error.code).toBe("ValidationError");
      }
    });

    it("AC-7: same attemptId is idempotent; reused token (sequential and concurrent) is rejected with zero double charge", async () => {
      const clock = makeMutableClock("2026-12-05T17:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const s = await seedAwaitingPaymentOrder({ totalCents: 5_000, clock });

      const attemptId = randomUUID();
      const token1 = `tok_fake_approve_${randomUUID()}`;

      // Same attemptId twice -> idempotent
      const r1 = await startCardPayment(
        { realm: "anon" },
        { orderId: s.orderId, token: token1, installments: 1, attemptId },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      const r2 = await startCardPayment(
        { realm: "anon" },
        { orderId: s.orderId, token: token1, installments: 1, attemptId },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(r1) && isOk(r2)).toBe(true);
      if (isOk(r1) && isOk(r2)) {
        expect(r2.value.payment.id).toBe(r1.value.payment.id);
      }

      // Same token with different attemptId -> TokenReused
      const reusedSeq = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: token1,
          installments: 1,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isErr(reusedSeq)).toBe(true);
      if (isErr(reusedSeq)) {
        expect(reusedSeq.error.code).toBe("TokenReused");
      }

      // Concurrent attempts with the SAME token on a fresh order -> at most 1 succeeds, other gets TokenReused
      const s2 = await seedAwaitingPaymentOrder({ totalCents: 5_000, clock });
      const sharedToken = `tok_fake_approve_${randomUUID()}`;
      const [c1, c2] = await Promise.all([
        startCardPayment(
          { realm: "anon" },
          {
            orderId: s2.orderId,
            token: sharedToken,
            installments: 1,
            attemptId: randomUUID(),
          },
          {
            db: ctx.appDb,
            clock,
            jobQueue: s2.queue,
            providers: { fake },
            allowAccessLink: true,
          },
        ),
        startCardPayment(
          { realm: "anon" },
          {
            orderId: s2.orderId,
            token: sharedToken,
            installments: 1,
            attemptId: randomUUID(),
          },
          {
            db: ctx.appDb,
            clock,
            jobQueue: s2.queue,
            providers: { fake },
            allowAccessLink: true,
          },
        ),
      ]);

      const successes = [c1, c2].filter(isOk);
      const failures = [c1, c2].filter(isErr);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0]?.error.code).toBe("TokenReused");

      const persistedRows = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.orderId, s2.orderId));
      expect(persistedRows).toHaveLength(1);
    });

    it("0.4d: IN_REVIEW card payment approved AFTER order expiration triggers late-payment refund requested + manager alert", async () => {
      const clock = makeMutableClock("2026-12-05T18:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const s = await seedAwaitingPaymentOrder({ totalCents: 9_000, clock });

      const inRev = await startCardPayment(
        { realm: "anon" },
        {
          orderId: s.orderId,
          token: `tok_fake_review_${randomUUID()}`,
          installments: 3,
          attemptId: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          jobQueue: s.queue,
          providers: { fake },
          allowAccessLink: true,
        },
      );
      expect(isOk(inRev)).toBe(true);
      if (!isOk(inRev)) return;
      expect(inRev.value.payment.status).toBe("IN_REVIEW");

      // Advance clock past order.expiresAt (60 min) and expire reservations
      clock.advanceMs(65 * 60_000);
      const expRes = await runExpireReservationsJob({
        db: ctx.appDb,
        clock,
        jobQueue: s.queue,
      });
      expect(expRes.expired).toBe(1);

      const [expiredOrder] = await ctx.appDb
        .select({ status: order.status })
        .from(order)
        .where(eq(order.id, s.orderId));
      expect(expiredOrder?.status).toBe("EXPIRED");

      // Provider finishes antifraud review and approves late -> reconcile catches it
      fake.simulatePaid(inRev.value.payment.providerRef);
      const rec = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock,
        jobQueue: s.queue,
        providers: { fake },
      });
      expect(rec.updatedCount).toBeGreaterThanOrEqual(1);

      const [payAfter] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, inRev.value.payment.id));
      expect(payAfter?.status).toBe("PAID");
      expect(payAfter?.needsReview).toBe(true);
      expect(payAfter?.reviewReason).toBe("order_expired");

      const refunds = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.paymentId, inRev.value.payment.id));
      expect(refunds).toHaveLength(1);
      expect(refunds[0]?.status).toBe("requested");
      expect(refunds[0]?.amountCents).toBe(9_000);
    });

    it("AC-6: active card provider origins are injected ONLY on /pagar/* (via proxy snapshot) when card is enabled; other routes never contain them", async () => {
      const admin = makeStaff("admin", [], "Admin CSP");

      const overrides: Partial<Record<"pagbank" | "cielo", CspExtraOrigins>> = {
        pagbank: {
          scriptSrc: ["https://sdk.pagbank-synth.example"],
          frameSrc: ["https://frame.pagbank-synth.example"],
          connectSrc: ["https://api.pagbank-synth.example"],
        },
        cielo: {
          scriptSrc: ["https://sdk.cielo-synth.example"],
          frameSrc: ["https://frame.cielo-synth.example"],
          connectSrc: ["https://api.cielo-synth.example"],
        },
      };

      const pagarCspFor = async (): Promise<string> => {
        await refreshActiveCardCspOrigins({ cspOverrides: overrides });
        const res = proxy(new NextRequest("http://127.0.0.1:3000/pagar/abc123"));
        return (
          res.headers.get("content-security-policy") ??
          res.headers.get("content-security-policy-report-only") ??
          ""
        );
      };
      const otherCsp = (path: string): string => {
        const res = proxy(new NextRequest(`http://127.0.0.1:3000${path}`));
        return (
          res.headers.get("content-security-policy") ??
          res.headers.get("content-security-policy-report-only") ??
          ""
        );
      };

      resetActiveCardCspSnapshotForTests();

      // Card disabled -> no provider origins anywhere
      await setSetting(admin, "payments.card.provider", "pagbank", { db: ctx.appDb });
      await setSetting(admin, "payments.card.enabled", false, { db: ctx.appDb });
      let csp = await pagarCspFor();
      expect(csp).not.toContain("synth.example");
      expect(csp).toContain("frame-src 'none'");

      // Enabled + pagbank -> ONLY pagbank origins on /pagar
      await setSetting(admin, "payments.card.enabled", true, { db: ctx.appDb });
      csp = await pagarCspFor();
      expect(csp).toContain("https://sdk.pagbank-synth.example");
      expect(csp).toContain("frame-src https://frame.pagbank-synth.example");
      expect(csp).not.toContain("cielo-synth.example");
      expect(csp).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);

      // Other sensitive routes keep NO provider origins
      for (const path of ["/checkout", "/pedido/abc123", "/conta/entrar", "/admin/login"]) {
        const other = otherCsp(path);
        expect(other).not.toContain("synth.example");
        expect(other).toContain("frame-src 'none'");
      }

      // Switch to cielo -> ONLY cielo origins
      await setSetting(admin, "payments.card.provider", "cielo", { db: ctx.appDb });
      csp = await pagarCspFor();
      expect(csp).toContain("https://sdk.cielo-synth.example");
      expect(csp).not.toContain("pagbank-synth.example");

      resetActiveCardCspSnapshotForTests();
    });
  },
);
