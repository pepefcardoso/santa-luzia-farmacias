import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as pagbankWebhookPost } from "@/app/api/webhooks/pagbank/route";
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
import { PagBankPaymentProvider } from "@/modules/payments/providers/pagbank";
import {
  resolveProviderByName,
  resolveProviderForMethod,
} from "@/modules/payments/providers/registry";
import { payment, paymentEvent } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import {
  startMockPagBankServer,
  type MockPagBankServer,
} from "@/tests/fixtures/pagbank/mock-server";
import { makeOrder, makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const SYNTHETIC_TEST_PAYER = {
  name: "Maria Teste Sintetica",
  email: "maria.sintetica@example.test",
  tax_id: "11144477735",
} as const;

function makeAdmin(): StaffActor {
  return {
    realm: "staff",
    id: randomUUID(),
    name: "Admin PagBank",
    email: "admin-pagbank@santaluzia.test",
    role: "admin",
    unitIds: [],
    isAdmin: true,
  };
}

async function seedAwaitingPaymentOrder(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  clock: ReturnType<typeof createFixedClock>,
  options?: { priceCents?: number; provider?: "pagbank" | "fake" },
) {
  const unit = await makeUnitWithProfile(ctx);
  await setSetting(admin, "checkout.enabled", true, {
    unitId: unit.id,
    db: ctx.appDb,
  });
  await setSetting(
    admin,
    "payments.pix.provider",
    options?.provider ?? "pagbank",
    { db: ctx.appDb },
  );
  await setSetting(admin, "payments.pix.enabled", true, { db: ctx.appDb });
  await setSetting(admin, "payments.pixTtlMinutes", 30, { db: ctx.appDb });

  const catRes = await createCategory(
    admin,
    {
      name: `Higiene ${randomUUID().slice(0, 6)}`,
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
      name: `Sabonete Liquido ${randomUUID().slice(0, 6)}`,
      description:
        "Descrição sintética de produto de higiene pessoal com mais de trinta caracteres.",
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
    note: "Seed de estoque",
    now: clock.now(),
  });
  if (isErr(stockRes)) throw new Error(stockRes.error.message);

  const createdOrder = await makeOrder(ctx, {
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
    referenceId: createdOrder.id,
    lines: [{ productId: prodRes.value.id, qty: 1 }],
    expiresAt: new Date(clock.now().getTime() + 60 * 60_000),
    now: clock.now(),
  });
  if (isErr(reserveRes)) throw new Error(reserveRes.error.message);

  return { unit, order: createdOrder, priceCents };
}

describe.skipIf(!hasDatabase)(
  "F3b-03 PagBank Pix integration (real Postgres + local mock HTTP server)",
  () => {
    let ctx: IntegrationDbContext;
    let mockServer: MockPagBankServer;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      mockServer = await startMockPagBankServer();
    }, 30_000);

    afterAll(async () => {
      await mockServer.close();
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
      mockServer.reset();
    });

    it("Step 0.5: createPixPayment with default PagBank adapter (no LGPD payer data) returns controlled ProviderError without persisting payment", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const admin = makeAdmin();
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock);

      const env = {
        NODE_ENV: "development",
        PAGBANK_ENV: "sandbox",
        PAGBANK_BASE_URL: "https://sandbox.api.pagseguro.com",
        PAGBANK_TOKEN: mockServer.token,
        NEXT_PUBLIC_APP_URL: "https://loja.example.test",
      };

      const res = await createPixPayment(
        admin,
        { orderId: ord.id },
        { db: ctx.appDb, clock, env },
      );

      expect(isErr(res)).toBe(true);
      if (isErr(res)) {
        expect(res.error.code).toBe("ProviderError");
        expect(res.error.message).not.toContain(mockServer.token);
        expect(res.error.message).toMatch(/indisponível/i);
      }

      const rows = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.orderId, ord.id));
      expect(rows).toHaveLength(0);
    });

    it("F3b-03 end-to-end + AC-3 + AC-5: createPix -> /api/webhooks/pagbank -> getPayment -> PAID -> markPaid once; tampered rejected; duplicate & out-of-order no-ops; zero token/PII leakage", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const admin = makeAdmin();
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock);

      const logLines: string[] = [];
      const sink = new Writable({
        write(chunk, _enc, cb) {
          logLines.push(chunk.toString("utf8"));
          cb();
        },
      });
      const capturedLogger = createLogger({ level: "trace", destination: sink });

      const provider = new PagBankPaymentProvider({
        baseUrl: mockServer.baseUrl,
        token: mockServer.token,
        appUrl: "https://loja.example.test",
        clock,
        logger: capturedLogger,
        resolvePayer: () => SYNTHETIC_TEST_PAYER,
      });

      const queue = createJobQueue({ db: ctx.appDb, clock });
      registerPaymentProcessEventHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { pagbank: provider },
      });

      // 1. Create Pix idempotently (same reference_id / idempotencyKey)
      const idempotencyKey = `order:${ord.id}:pix:1`;
      const p1 = await createPixPayment(
        admin,
        { orderId: ord.id, idempotencyKey },
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isOk(p1)).toBe(true);
      if (isErr(p1)) return;

      const p2 = await createPixPayment(
        admin,
        { orderId: ord.id, idempotencyKey },
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isOk(p2)).toBe(true);
      if (isOk(p2)) {
        expect(p2.value.id).toBe(p1.value.id);
        expect(p2.value.providerRef).toBe(p1.value.providerRef);
      }

      // 2. Mark order PAID on mock PagBank server
      mockServer.markOrderPaid(p1.value.providerRef, {
        paidAt: "2026-12-05T12:03:00.000Z",
      });

      // 3. Tampered webhook rejected with 401 and writes 0 events (AC-3)
      const tampered = mockServer.buildTamperedWebhook(p1.value.providerRef);
      const badRes = await handleProviderEvent(
        "pagbank",
        tampered.rawBody,
        tampered.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isErr(badRes)).toBe(true);
      if (isErr(badRes)) {
        expect(badRes.error.code).toBe("InvalidSignature");
        expect(badRes.error.httpStatus).toBe(401);
      }
      expect(await ctx.appDb.select().from(paymentEvent)).toHaveLength(0);

      // 4. Valid signed webhook via thin Route Handler check (413 on oversize body)
      const oversizeReq = new NextRequest(
        "https://loja.example.test/api/webhooks/pagbank",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(300 * 1024),
          },
          body: "{}",
        },
      );
      const oversizeRes = await pagbankWebhookPost(oversizeReq);
      expect(oversizeRes.status).toBe(413);

      // 5. Valid webhook -> inbox + job -> getPayment -> PAID -> markPaid once
      const valid = mockServer.buildSignedWebhook(p1.value.providerRef);
      const accepted1 = await handleProviderEvent(
        "pagbank",
        valid.rawBody,
        valid.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isOk(accepted1)).toBe(true);
      if (isErr(accepted1)) return;
      expect(accepted1.value.duplicate).toBe(false);
      expect(accepted1.value.paymentEventId).toBeTruthy();

      // Duplicate webhook delivery is a no-op
      const acceptedDup = await handleProviderEvent(
        "pagbank",
        valid.rawBody,
        valid.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isOk(acceptedDup)).toBe(true);
      if (isOk(acceptedDup)) {
        expect(acceptedDup.value.duplicate).toBe(true);
      }

      // Process queued event
      const proc = await processEvent(accepted1.value.paymentEventId!, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { pagbank: provider },
      });
      expect(isOk(proc)).toBe(true);
      if (isOk(proc)) {
        expect(proc.value.outcome).toBe("paid");
        expect(proc.value.currentStatus).toBe("PAID");
      }

      const [updatedOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, ord.id));
      expect(updatedOrder?.status).toBe("PAID");

      const paidHistory = await ctx.appDb
        .select()
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, ord.id));
      expect(paidHistory.filter((h) => h.toStatus === "PAID")).toHaveLength(1);

      // Out-of-order late WAITING webhook after PAID is ignored without reverting status
      mockServer.setOrderChargeStatus(p1.value.providerRef, "WAITING");
      const outOfOrder = mockServer.buildSignedWebhook(p1.value.providerRef);
      const oooAccepted = await handleProviderEvent(
        "pagbank",
        outOfOrder.rawBody,
        outOfOrder.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isOk(oooAccepted)).toBe(true);
      if (isOk(oooAccepted) && oooAccepted.value.paymentEventId) {
        const oooProc = await processEvent(oooAccepted.value.paymentEventId, {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { pagbank: provider },
        });
        expect(isOk(oooProc)).toBe(true);
        if (isOk(oooProc)) {
          expect(oooProc.value.outcome).toBe("invalid_transition_ignored");
          expect(oooProc.value.currentStatus).toBe("PAID");
        }
      }

      // AC-5: verify zero token/PII in logs, payment_event.payload, and audit_log
      const events = await ctx.appDb.select().from(paymentEvent);
      for (const ev of events) {
        expect(() => assertNoPaymentSensitiveData(ev.payload)).not.toThrow();
        const serialized = JSON.stringify(ev.payload);
        expect(serialized).not.toContain(mockServer.token);
        expect(serialized).not.toContain(SYNTHETIC_TEST_PAYER.tax_id);
        expect(serialized).not.toContain(SYNTHETIC_TEST_PAYER.email);
      }

      const audits = await ctx.appDb.select().from(auditLog);
      const auditBlob = JSON.stringify(audits);
      expect(auditBlob).not.toContain(mockServer.token);
      expect(auditBlob).not.toContain(SYNTHETIC_TEST_PAYER.tax_id);

      const logBlob = logLines.join("\n");
      expect(logBlob).not.toContain(mockServer.token);
      expect(logBlob).not.toContain(SYNTHETIC_TEST_PAYER.tax_id);
      expect(logBlob).not.toContain(SYNTHETIC_TEST_PAYER.email);
    });

    it("AC-4: timeout/5xx on PagBank getPayment causes payments.process_event job to retry and succeed once PagBank recovers", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const admin = makeAdmin();
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock);

      const provider = new PagBankPaymentProvider({
        baseUrl: mockServer.baseUrl,
        token: mockServer.token,
        appUrl: "https://loja.example.test",
        timeoutMs: 80,
        clock,
        resolvePayer: () => SYNTHETIC_TEST_PAYER,
      });

      const queue = createJobQueue({ db: ctx.appDb, clock });
      registerPaymentProcessEventHandler(queue, {
        db: ctx.appDb,
        clock,
        providers: { pagbank: provider },
      });

      const created = await createPixPayment(
        admin,
        { orderId: ord.id },
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isOk(created)).toBe(true);
      if (isErr(created)) return;

      mockServer.markOrderPaid(created.value.providerRef, {
        paidAt: "2026-12-05T12:01:00.000Z",
      });
      const valid = mockServer.buildSignedWebhook(created.value.providerRef);
      const accepted = await handleProviderEvent(
        "pagbank",
        valid.rawBody,
        valid.headers,
        { db: ctx.appDb, clock, jobQueue: queue, providers: { pagbank: provider } },
      );
      expect(isOk(accepted)).toBe(true);

      // Inject a single 503 on getOrder -> first job attempt fails and is rescheduled
      mockServer.setFault("getOrder", { type: "http", status: 503, remaining: 1 });
      const firstRun = await queue.runOnce({ clock });
      expect(firstRun.failed).toBe(1);

      const [jobAfterFail] = await ctx.appDb.select().from(job);
      expect(jobAfterFail?.status).toBe("pending");
      expect(jobAfterFail?.attempts).toBe(1);

      // Advance clock past backoff so retry executes; PagBank now responds 200 PAID
      const retryClock = createFixedClock("2026-12-05T12:05:00.000Z");
      const secondRun = await queue.runOnce({ clock: retryClock });
      expect(secondRun.succeeded).toBe(1);

      const [updatedOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, ord.id));
      expect(updatedOrder?.status).toBe("PAID");
    });

    it("F3b-03 Pix expiration without webhook: payments.expire_pix transitions expired pending PagBank Pix to EXPIRED", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const admin = makeAdmin();
      const { order: ord } = await seedAwaitingPaymentOrder(ctx, admin, clock);

      const provider = new PagBankPaymentProvider({
        baseUrl: mockServer.baseUrl,
        token: mockServer.token,
        appUrl: "https://loja.example.test",
        clock,
        resolvePayer: () => SYNTHETIC_TEST_PAYER,
      });

      const created = await createPixPayment(
        admin,
        { orderId: ord.id },
        { db: ctx.appDb, clock, providers: { pagbank: provider } },
      );
      expect(isOk(created)).toBe(true);
      if (isErr(created)) return;

      // Advance past 30-minute Pix TTL without sending any webhook
      const laterClock = createFixedClock("2026-12-05T12:31:00.000Z");
      const expired = await runExpirePixPaymentsJob({
        db: ctx.appDb,
        clock: laterClock,
        providers: { pagbank: provider },
      });
      expect(expired.expiredCount).toBe(1);
      expect(expired.paymentIds).toContain(created.value.id);

      const [row] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, created.value.id));
      expect(row?.status).toBe("EXPIRED");
    });

    it("AC-7: when PagBank is disabled (payments.pix.provider=fake), missing PagBank credentials do not block app or registry", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const admin = makeAdmin();
      await seedAwaitingPaymentOrder(ctx, admin, clock, { provider: "fake" });

      const envWithoutPagBank = { NODE_ENV: "development" };
      const resolvedPix = await resolveProviderForMethod("pix", {
        db: ctx.appDb,
        clock,
        env: envWithoutPagBank,
      });
      expect(isOk(resolvedPix)).toBe(true);
      if (isOk(resolvedPix)) {
        expect(resolvedPix.value.name).toBe("fake");
      }

      const explicitPagBank = resolveProviderByName("pagbank", {
        env: envWithoutPagBank,
      });
      expect(isErr(explicitPagBank)).toBe(true);
      if (isErr(explicitPagBank)) {
        expect(explicitPagBank.error.code).toBe("ProviderNotConfigured");
      }
    });
  },
);
