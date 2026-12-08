import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as webhookPost } from "@/app/api/webhooks/payments/[provider]/route";
import { auditLog, domainEvent } from "@/lib/db/schema";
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
import { cancelOrder, expireOrder } from "@/modules/orders/commands";
import { SYSTEM_ACTOR } from "@/modules/orders/policies";
import { order, orderStatusHistory } from "@/modules/orders/schema";
import {
  createPixPayment,
  handleProviderEvent,
  processEvent,
  registerPaymentProcessEventHandler,
  runExpirePixPaymentsJob,
} from "@/modules/payments/commands";
import { assertNoPaymentSensitiveData } from "@/modules/payments/dto";
import { PAYMENT_SYSTEM_ACTOR } from "@/modules/payments/policies";
import {
  FAKE_WEBHOOK_SIGNATURE_HEADER,
  FakePaymentProvider,
} from "@/modules/payments/providers/fake/fake-provider";
import { getPaymentStatus } from "@/modules/payments/queries";
import { payment, paymentEvent, refund } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import { makeOrder, makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeAdmin(): StaffActor {
  return {
    realm: "staff",
    id: randomUUID(),
    name: "Admin Pagamentos",
    email: "admin-pay@santaluzia.test",
    role: "admin",
    unitIds: [],
    isAdmin: true,
  };
}

async function seedAwaitingPaymentOrder(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  clock: ReturnType<typeof createFixedClock>,
  options?: { priceCents?: number; qty?: number },
) {
  const unit = await makeUnitWithProfile(ctx);
  await setSetting(admin, "checkout.enabled", true, {
    unitId: unit.id,
    db: ctx.appDb,
  });
  await setSetting(admin, "payments.pix.provider", "fake", { db: ctx.appDb });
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

  const priceCents = options?.priceCents ?? 4990;
  const prodRes = await createProduct(
    admin,
    {
      name: `Shampoo Teste ${randomUUID().slice(0, 6)}`,
      description:
        "Descrição sintética de produto de perfumaria com mais de trinta caracteres para testes.",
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
    alt: "Imagem sintética de produto",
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
    note: "Seed de estoque",
    now: clock.now(),
  });
  if (isErr(stockRes)) throw new Error(stockRes.error.message);

  const qty = options?.qty ?? 1;
  const createdOrder = await makeOrder(ctx, {
    unitId: unit.id,
    productId: prodRes.value.id,
    quantity: qty,
    unitPriceCents: priceCents,
    status: "AWAITING_PAYMENT",
    paymentMode: "online",
    fulfillmentType: "pickup",
  });

  const reserved = await reserve(ctx.appDb, {
    unitId: unit.id,
    referenceType: "order",
    referenceId: createdOrder.id,
    lines: [{ productId: prodRes.value.id, qty }],
    expiresAt: new Date(clock.now().getTime() + 120 * 60_000),
    now: clock.now(),
  });
  if (isErr(reserved)) throw new Error(reserved.error.message);

  return { unit, order: createdOrder };
}

describe.skipIf(!hasDatabase)(
  "F3b-01 Payment domain, idempotency, webhook inbox, divergences, and jobs (integration)",
  () => {
    let ctx: IntegrationDbContext;
    let admin: StaffActor;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      admin = makeAdmin();
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    it("AC-3: createPixPayment is idempotent by key, rejects 2nd PENDING Pix (including concurrent), and uses order total from DB", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 6500,
      });

      const key1 = `order:${ord.id}:pix:1`;
      const p1 = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id, idempotencyKey: key1 },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      expect(isOk(p1)).toBe(true);
      if (!isOk(p1)) return;
      expect(p1.value.amountCents).toBe(6500);
      expect(p1.value.status).toBe("PENDING");
      expect(p1.value.pixEmv).toBeTruthy();

      // Same idempotency key returns the exact same payment
      const p1Repeat = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id, idempotencyKey: key1 },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      expect(isOk(p1Repeat)).toBe(true);
      if (isOk(p1Repeat)) {
        expect(p1Repeat.value.id).toBe(p1.value.id);
      }

      // Second PENDING Pix with different key is rejected
      const p2 = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id, idempotencyKey: `order:${ord.id}:pix:2` },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      expect(isErr(p2)).toBe(true);
      if (isErr(p2)) {
        expect(p2.error.code).toBe("PendingPixExists");
      }

      // Concurrency test on a fresh order: 2 simultaneous createPixPayment with distinct keys -> only 1 succeeds
      const { order: ord2 } = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 3200,
      });
      const [c1, c2] = await Promise.all([
        createPixPayment(
          PAYMENT_SYSTEM_ACTOR,
          { orderId: ord2.id, idempotencyKey: `order:${ord2.id}:pix:1` },
          { db: ctx.appDb, clock, providers: { fake } },
        ),
        createPixPayment(
          PAYMENT_SYSTEM_ACTOR,
          { orderId: ord2.id, idempotencyKey: `order:${ord2.id}:pix:2` },
          { db: ctx.appDb, clock, providers: { fake } },
        ),
      ]);
      const successes = [c1, c2].filter(isOk);
      const failures = [c1, c2].filter(isErr);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.error.code).toBe("PendingPixExists");

      // UI status query returns normalized DTO
      const statusRes = await getPaymentStatus(admin, p1.value.id, {
        db: ctx.appDb,
      });
      expect(isOk(statusRes)).toBe(true);
      if (isOk(statusRes)) {
        expect(statusRes.value.status).toBe("PENDING");
        expect(statusRes.value.amountCents).toBe(6500);
      }
    });

    it("AC-5: webhook with invalid signature returns 401 and writes ZERO payment_event rows (service + Route Handler)", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock);
      const created = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(created)) throw new Error("Failed to create pix");

      const validEnv = fake.buildSignedWebhook({
        eventId: "evt_bad_sig_1",
        providerRef: created.value.providerRef,
        status: "PAID",
      });
      const badHeaders = {
        ...validEnv.headers,
        [FAKE_WEBHOOK_SIGNATURE_HEADER]: "f".repeat(64),
      };

      const res = await handleProviderEvent(
        "fake",
        validEnv.rawBody,
        badHeaders,
        { db: ctx.appDb, clock, providers: { fake } },
      );
      expect(isErr(res)).toBe(true);
      if (isErr(res)) {
        expect(res.error.code).toBe("InvalidSignature");
        expect(res.error.httpStatus).toBe(401);
      }

      // Also test the thin Next 16 Route Handler directly
      const req = new NextRequest(
        "http://127.0.0.1:3000/api/webhooks/payments/fake",
        {
          method: "POST",
          body: validEnv.rawBody,
          headers: badHeaders,
        },
      );
      const httpRes = await webhookPost(req, {
        params: Promise.resolve({ provider: "fake" }),
      });
      expect(httpRes.status).toBe(401);

      const events = await ctx.appDb.select().from(paymentEvent);
      expect(events).toHaveLength(0);
    });

    it("AC-6: webhook claiming PAID leaves payment PENDING when provider getPayment still returns PENDING", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const queue = createJobQueue({ db: ctx.appDb });
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock);

      const created = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(created)) throw new Error("Failed to create pix");

      // Note: we do NOT call fake.simulatePaid() — fake.getPayment still returns PENDING!
      const webhook = fake.buildSignedWebhook({
        eventId: "evt_premature_paid_1",
        providerRef: created.value.providerRef,
        status: "PAID",
      });

      const handled = await handleProviderEvent(
        "fake",
        webhook.rawBody,
        webhook.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { fake } },
      );
      expect(isOk(handled)).toBe(true);
      if (!isOk(handled) || !handled.value.paymentEventId) return;

      const processed = await processEvent(handled.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(processed)).toBe(true);
      if (isOk(processed)) {
        expect(processed.value.outcome).toBe("unchanged");
        expect(processed.value.currentStatus).toBe("PENDING");
      }

      const [orderRow] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, ord.id));
      expect(orderRow?.status).toBe("AWAITING_PAYMENT");
    });

    it("AC-4: duplicate (provider, event_id) & concurrent processEvent transition state once; markPaid runs once; out-of-order event does not regress terminal state", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const queue = createJobQueue({ db: ctx.appDb });
      registerPaymentProcessEventHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { fake },
      });

      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock);
      const created = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(created)) throw new Error("Failed to create pix");

      fake.simulatePaid(created.value.providerRef);
      const webhook = fake.buildSignedWebhook({
        eventId: "evt_paid_dup_1",
        providerRef: created.value.providerRef,
        status: "PAID",
      });

      // Duplicate webhook delivery
      const h1 = await handleProviderEvent(
        "fake",
        webhook.rawBody,
        webhook.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { fake } },
      );
      const h2 = await handleProviderEvent(
        "fake",
        webhook.rawBody,
        webhook.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { fake } },
      );
      expect(isOk(h1) && !h1.value.duplicate).toBe(true);
      expect(isOk(h2) && h2.value.duplicate).toBe(true);
      if (!isOk(h1) || !h1.value.paymentEventId) return;

      // Two concurrent executions of processEvent on the same paymentEventId
      const [p1, p2] = await Promise.all([
        processEvent(h1.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { fake },
        }),
        processEvent(h1.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { fake },
        }),
      ]);
      expect(isOk(p1) && isOk(p2)).toBe(true);
      const outcomes = [
        isOk(p1) ? p1.value.outcome : null,
        isOk(p2) ? p2.value.outcome : null,
      ].sort();
      expect(outcomes).toEqual(["already_processed", "paid"]);

      // Order transitioned to PAID exactly once
      const paidHistory = await ctx.appDb
        .select()
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, ord.id));
      expect(paidHistory.filter((h) => h.toStatus === "PAID")).toHaveLength(1);

      // Out-of-order event after terminal EXPIRED does NOT regress state
      const { order: ord2 } = await seedAwaitingPaymentOrder(ctx, admin, clock);
      const pix2 = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord2.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(pix2)) throw new Error("Failed to create pix2");

      // Expire pix2 via job at +31m
      const laterClock = createFixedClock("2026-12-05T12:31:00.000Z");
      const expired = await runExpirePixPaymentsJob({
        db: ctx.appDb,
        clock: laterClock,
        providers: { fake },
      });
      expect(expired.expiredCount).toBe(1);
      // Idempotent re-run
      const expiredAgain = await runExpirePixPaymentsJob({
        db: ctx.appDb,
        clock: laterClock,
        providers: { fake },
      });
      expect(expiredAgain.expiredCount).toBe(0);

      // Late out-of-order PAID webhook arrives after EXPIRED -> terminal state stays EXPIRED
      fake.simulatePaid(pix2.value.providerRef);
      const lateWebhook = fake.buildSignedWebhook({
        eventId: "evt_late_after_expired_1",
        providerRef: pix2.value.providerRef,
        status: "PAID",
      });
      const hLate = await handleProviderEvent(
        "fake",
        lateWebhook.rawBody,
        lateWebhook.headers,
        { db: ctx.appDb, clock: laterClock, jobQueue: queue, providers: { fake } },
      );
      if (!isOk(hLate) || !hLate.value.paymentEventId) return;
      const pLate = await processEvent(hLate.value.paymentEventId, {
        db: ctx.appDb,
        clock: laterClock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(pLate)).toBe(true);
      if (isOk(pLate)) {
        expect(pLate.value.outcome).toBe("terminal_ignored");
        expect(pLate.value.currentStatus).toBe("EXPIRED");
      }
    });

    it("AC-7: amount mismatch does NOT mark order paid, flags needs_review, and enqueues manager alert", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const queue = createJobQueue({ db: ctx.appDb });
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 5000,
      });

      const created = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(created)) throw new Error("Failed to create pix");

      // Provider reports a different paid amount (4500 != 5000)
      fake.simulatePaid(created.value.providerRef, { amountCents: 4500 });
      const webhook = fake.buildSignedWebhook({
        eventId: "evt_mismatch_1",
        providerRef: created.value.providerRef,
        status: "PAID",
        amountCents: 4500,
      });

      const h = await handleProviderEvent(
        "fake",
        webhook.rawBody,
        webhook.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { fake } },
      );
      if (!isOk(h) || !h.value.paymentEventId) return;

      const p = await processEvent(h.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(p)).toBe(true);
      if (isOk(p)) {
        expect(p.value.outcome).toBe("needs_review");
      }

      const [orderRow] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, ord.id));
      expect(orderRow?.status).toBe("AWAITING_PAYMENT");

      const [payRow] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, created.value.id));
      expect(payRow?.needsReview).toBe(true);
      expect(payRow?.reviewReason).toBe("amount_mismatch");

      const alertJobs = await ctx.appDb
        .select()
        .from(job)
        .where(eq(job.name, "notifications.send_email"));
      expect(
        alertJobs.some(
          (j) =>
            (j.data as { template?: string }).template ===
            "order.payment_divergence_alert",
        ),
      ).toBe(true);
    });

    it("AC-8: confirmed payment for EXPIRED or CANCELLED order creates refund requested and manager alert", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const queue = createJobQueue({ db: ctx.appDb });

      // 1) EXPIRED order
      const { order: expiredOrd } = await seedAwaitingPaymentOrder(
        ctx,
        admin,
        clock,
        { priceCents: 4200 },
      );
      const pixExp = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: expiredOrd.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(pixExp)) throw new Error("Failed to create pixExp");

      const expRes = await expireOrder(SYSTEM_ACTOR, expiredOrd.id, {
        db: ctx.appDb,
        clock,
      });
      expect(isOk(expRes)).toBe(true);

      fake.simulatePaid(pixExp.value.providerRef);
      const whExp = fake.buildSignedWebhook({
        eventId: "evt_paid_expired_order_1",
        providerRef: pixExp.value.providerRef,
        status: "PAID",
      });
      const hExp = await handleProviderEvent(
        "fake",
        whExp.rawBody,
        whExp.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { fake } },
      );
      if (!isOk(hExp) || !hExp.value.paymentEventId) return;
      const pExp = await processEvent(hExp.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(pExp)).toBe(true);
      if (isOk(pExp)) {
        expect(pExp.value.outcome).toBe("refund_requested");
        expect(pExp.value.refundId).toBeTruthy();
      }

      const expRefunds = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.orderId, expiredOrd.id));
      expect(expRefunds).toHaveLength(1);
      expect(expRefunds[0]?.status).toBe("requested");
      expect(expRefunds[0]?.amountCents).toBe(4200);

      // 2) CANCELLED order
      const { order: cancelledOrd } = await seedAwaitingPaymentOrder(
        ctx,
        admin,
        clock,
        { priceCents: 3100 },
      );
      const pixCanc = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: cancelledOrd.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(pixCanc)) throw new Error("Failed to create pixCanc");

      const cancRes = await cancelOrder(
        admin,
        { orderId: cancelledOrd.id, reasonCode: "customer_request" },
        { db: ctx.appDb, clock },
      );
      expect(isOk(cancRes)).toBe(true);

      fake.simulatePaid(pixCanc.value.providerRef);
      const whCanc = fake.buildSignedWebhook({
        eventId: "evt_paid_cancelled_order_1",
        providerRef: pixCanc.value.providerRef,
        status: "PAID",
      });
      const hCanc = await handleProviderEvent(
        "fake",
        whCanc.rawBody,
        whCanc.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { fake } },
      );
      if (!isOk(hCanc) || !hCanc.value.paymentEventId) return;
      const pCanc = await processEvent(hCanc.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(pCanc)).toBe(true);
      if (isOk(pCanc)) {
        expect(pCanc.value.outcome).toBe("refund_requested");
      }

      const cancRefunds = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.orderId, cancelledOrd.id));
      expect(cancRefunds).toHaveLength(1);
      expect(cancRefunds[0]?.status).toBe("requested");
      expect(cancRefunds[0]?.amountCents).toBe(3100);
    });

    it("AC-10 & grants: zero PAN/CVV/token/secret in payment_event, audit_log, domain_event, and job; app role cannot DELETE", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const fake = new FakePaymentProvider({ clock });
      const queue = createJobQueue({ db: ctx.appDb });
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock, {
        priceCents: 2800,
      });

      const created = await createPixPayment(
        PAYMENT_SYSTEM_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, providers: { fake } },
      );
      if (!isOk(created)) throw new Error("Failed to create pix");

      fake.simulatePaid(created.value.providerRef);
      const webhook = fake.buildSignedWebhook({
        eventId: "evt_scan_1",
        providerRef: created.value.providerRef,
        status: "PAID",
        extraIgnored: {
          card_token: "tok_secret_never_persist",
          cvv: "999",
          pan: "4111111111111111",
        },
      });

      const h = await handleProviderEvent(
        "fake",
        webhook.rawBody,
        webhook.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { fake } },
      );
      if (!isOk(h) || !h.value.paymentEventId) return;
      await processEvent(h.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });

      const [peRows, auditRows, domainRows, jobRows] = await Promise.all([
        ctx.appDb.select().from(paymentEvent),
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
      ]);

      for (const row of peRows) {
        expect(() => assertNoPaymentSensitiveData(row.payload)).not.toThrow();
        const serialized = JSON.stringify(row.payload);
        expect(serialized).not.toContain("tok_secret_never_persist");
        expect(serialized).not.toContain("4111111111111111");
      }
      for (const row of auditRows) {
        expect(() => assertNoPaymentSensitiveData(row.payload)).not.toThrow();
      }
      for (const row of domainRows) {
        expect(() => assertNoPaymentSensitiveData(row.payload)).not.toThrow();
      }
      for (const row of jobRows) {
        expect(() => assertNoPaymentSensitiveData(row.data)).not.toThrow();
      }

      // Role `app` must NOT have DELETE privilege on payment, payment_event, or refund
      await expect(
        ctx.appPool.query(`DELETE FROM "payment" WHERE id = $1`, [
          created.value.id,
        ]),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        ctx.appPool.query(`DELETE FROM "payment_event" WHERE id = $1`, [
          h.value.paymentEventId,
        ]),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        ctx.appPool.query(`DELETE FROM "refund"`),
      ).rejects.toThrow(/permission denied/i);
    });
  },
);
