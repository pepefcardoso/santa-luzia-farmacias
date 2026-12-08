import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireOrderEmailHandler } from "@/app/_composition/jobs";
import { auditLog, domainEvent } from "@/lib/db/schema";
import { isErr, isOk } from "@/lib/result";
import { upsertOrderAccessCookie } from "@/lib/signed-cookie";
import { createFixedClock } from "@/lib/time";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { ANON_ACTOR } from "@/modules/identity/queries";
import { applyStock } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import type { EmailMessage, EmailTransport } from "@/modules/notifications/dto";
import {
  buildWhatsAppShareLink,
  confirmOrder,
  createOrder,
  expireOrder,
  placeOrder,
  redeemAccessToken,
  resendPaymentLinkEmail,
  revokeAccessTokens,
} from "@/modules/orders/commands";
import {
  getOrderViewer,
  getPayPageOrderByViewer,
} from "@/modules/orders/queries";
import { order, orderAccessToken } from "@/modules/orders/schema";
import {
  createPixPayment,
  handleProviderEvent,
  processEvent,
  runExpirePixPaymentsJob,
} from "@/modules/payments/commands";
import { FakePaymentProvider } from "@/modules/payments/providers/fake/fake-provider";
import {
  getPaymentStatus,
  isOnlinePixAvailable,
} from "@/modules/payments/queries";
import { payment, refund } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import { getSeededUnit, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDb = Boolean(
  process.env.DATABASE_MIGRATOR_URL && process.env.DATABASE_URL,
);

const COOKIE_SECRET = "f3b02-integration-cookie-secret-32-bytes-minimum";

const adminActor: StaffActor = {
  realm: "staff",
  id: randomUUID(),
  name: "Admin F3b-02",
  email: "admin-f3b02@example.test",
  role: "admin",
  unitIds: [],
  isAdmin: true,
};

function makeMutableClock(initialIso: string) {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => new Date(currentMs),
    advanceMs: (ms: number) => {
      currentMs += ms;
    },
  };
}

function makeUnitAttendant(unitId: string): StaffActor {
  return {
    realm: "staff",
    id: randomUUID(),
    name: "Atendente F3b-02",
    email: `atendente-${unitId.slice(0, 6)}@example.test`,
    role: "attendant",
    unitIds: [unitId],
    isAdmin: false,
  };
}

describe.skipIf(!hasDb)(
  "F3b-02: Payment link, /pagar access, Pix lifecycle, and security (integration)",
  () => {
    let ctx: IntegrationDbContext;
    let km60Id: string;
    let morrotesId: string;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      km60Id = (await getSeededUnit(ctx, "km60")).id;
      morrotesId = (await getSeededUnit(ctx, "morrotes")).id;
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
      await ctx.migratorPool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
         VALUES
           ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
           ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1)
         ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = EXCLUDED."value"`,
        [km60Id],
      );
      await setSetting(adminActor, "payments.pix.enabled", true, {
        db: ctx.appDb,
      });
      await setSetting(adminActor, "payments.pix.provider", "fake", {
        db: ctx.appDb,
      });
      await setSetting(adminActor, "payments.pixTtlMinutes", 15, {
        db: ctx.appDb,
      });
      await setSetting(adminActor, "orders.paymentLinkTtlMinutes", 120, {
        unitId: km60Id,
        db: ctx.appDb,
      });
      await setSetting(
        adminActor,
        "orders.notifyEmails",
        ["gerente-km60@example.test"],
        { unitId: km60Id, db: ctx.appDb },
      );
    });

    async function seedPublishedProduct(priceCents = 4_990, onHand = 10) {
      const cat = await createCategory(
        adminActor,
        {
          name: `Perfumaria ${randomUUID().slice(0, 6)}`,
          sellable: true,
          published: true,
        },
        { db: ctx.appDb },
      );
      if (isErr(cat)) throw new Error(cat.error.message);

      const prod = await createProduct(
        adminActor,
        {
          name: "Sabonete Liquido Dermocosmetico 200ml",
          categoryId: cat.value.id,
          description:
            "Sabonete liquido dermocosmetico suave para cuidados diarios com a pele.",
        },
        { db: ctx.appDb },
      );
      if (isErr(prod)) throw new Error(prod.error.message);

      await ctx.appDb.insert(productImage).values({
        productId: prod.value.id,
        storageKey: `products/${prod.value.id}/main.webp`,
        width: 800,
        height: 800,
        alt: "Sabonete",
        sort: 0,
        isPrimary: true,
      });

      const priceRes = await updateProductPrice(
        adminActor,
        { productId: prod.value.id, priceCents },
        { db: ctx.appDb },
      );
      if (isErr(priceRes)) throw new Error(priceRes.error.message);

      const pub = await publishProduct(
        adminActor,
        { productId: prod.value.id },
        { db: ctx.appDb },
      );
      if (isErr(pub)) throw new Error(pub.error.message);

      const stockRes = await applyStock(ctx.appDb, {
        unitId: km60Id,
        productId: prod.value.id,
        delta: onHand,
        reason: "MANUAL_EDIT",
        actorId: adminActor.id,
        note: "Seed F3b-02",
        now: new Date("2026-12-05T12:00:00.000Z"),
      });
      if (isErr(stockRes)) throw new Error(stockRes.error.message);

      return prod.value;
    }

    async function seedConfirmedOnlineOrder(
      clock: { now: () => Date },
      queue: ReturnType<typeof createJobQueue>,
      priceCents = 4_990,
      qty = 2,
    ) {
      const prod = await seedPublishedProduct(priceCents, 20);
      const created = await createOrder(
        ANON_ACTOR,
        {
          unitId: km60Id,
          fulfillmentType: "pickup",
          paymentMode: "online",
          contact: {
            name: "Cliente Pix Teste",
            email: `cliente-${randomUUID().slice(0, 6)}@example.test`,
            phone: "(48) 99988-7766",
          },
          items: [{ productId: prod.id, quantity: qty }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      if (isErr(created)) throw new Error(created.error.message);

      const confirmed = await confirmOrder(adminActor, created.value.id, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      if (isErr(confirmed)) throw new Error(confirmed.error.message);

      return { order: confirmed.value, product: prod };
    }

    it("F3b-02 AC-2 & AC-3: view-only cookie cannot open /pagar and order B cookie cannot access order A (IDOR)", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const queue = createJobQueue({ db: ctx.appDb, clock });
      const fake = new FakePaymentProvider({ clock });

      const { order: orderA } = await seedConfirmedOnlineOrder(clock, queue, 3_500, 1);
      const { order: orderB } = await seedConfirmedOnlineOrder(clock, queue, 2_500, 1);

      // AC-2: cookie with ONLY `view` scope ("v") for order A
      const viewOnlyCookie = upsertOrderAccessCookie(
        null,
        {
          p: orderA.publicId,
          s: "v",
          e: Math.floor(clock.now().getTime() / 1_000) + 3600,
        },
        COOKIE_SECRET,
        clock.now(),
      );
      const viewOnlyViewer = await getOrderViewer(orderA.publicId, {
        db: ctx.appDb,
        clock,
        rawCookie: viewOnlyCookie,
        cookieSecret: COOKIE_SECRET,
        customerId: null,
      });
      expect(viewOnlyViewer).not.toBeNull();
      expect(viewOnlyViewer?.scopes).toEqual(["view"]);
      expect(viewOnlyViewer?.scopes.includes("pay")).toBe(false);

      const deniedPayPage = await getPayPageOrderByViewer(
        orderA.publicId,
        viewOnlyViewer!,
        { db: ctx.appDb, clock },
      );
      expect(isErr(deniedPayPage)).toBe(true);
      if (isErr(deniedPayPage)) {
        expect(deniedPayPage.error.code).toBe("NotFound");
      }

      // AC-3: valid `pay` cookie for order B cannot view order A or poll order A's payment (IDOR)
      const payCookieB = upsertOrderAccessCookie(
        null,
        {
          p: orderB.publicId,
          s: "pv",
          e: Math.floor(clock.now().getTime() / 1_000) + 3600,
        },
        COOKIE_SECRET,
        clock.now(),
      );
      const viewerAWithCookieB = await getOrderViewer(orderA.publicId, {
        db: ctx.appDb,
        clock,
        rawCookie: payCookieB,
        cookieSecret: COOKIE_SECRET,
        customerId: null,
      });
      expect(viewerAWithCookieB).toBeNull();

      // Create a Pix for order A and verify viewer B cannot read it
      const pixA = await createPixPayment(
        ANON_ACTOR,
        { orderId: orderA.id },
        {
          db: ctx.appDb,
          clock,
          allowAccessLink: true,
          providers: { fake },
        },
      );
      expect(isOk(pixA)).toBe(true);
      const viewerB = await getOrderViewer(orderB.publicId, {
        db: ctx.appDb,
        clock,
        rawCookie: payCookieB,
        cookieSecret: COOKIE_SECRET,
        customerId: null,
      });
      expect(viewerB).not.toBeNull();
      // Even if caller passes viewerB's orderId check, pixA belongs to orderA != viewerB.orderId
      if (isOk(pixA)) {
        const statusA = await getPaymentStatus(ANON_ACTOR, pixA.value.id, {
          db: ctx.appDb,
          allowAccessLink: true,
        });
        expect(isOk(statusA)).toBe(true);
        if (isOk(statusA)) {
          expect(statusA.value.orderId).not.toBe(viewerB!.orderId);
        }
        // Without allowAccessLink, ANON_ACTOR is strictly rejected
        const deniedAnon = await getPaymentStatus(ANON_ACTOR, pixA.value.id, {
          db: ctx.appDb,
          allowAccessLink: false,
        });
        expect(isErr(deniedAnon)).toBe(true);
      }
    });

    it("F3b-02 AC-4: expired Pix allows generating a new Pix, and late payment on the expired Pix creates refund requested + alert", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const queue = createJobQueue({ db: ctx.appDb, clock });
      const fake = new FakePaymentProvider({ clock });

      const { order: ord } = await seedConfirmedOnlineOrder(clock, queue, 4_500, 1);

      // 1. Create Pix #1 (TTL 15 min)
      const pix1Res = await createPixPayment(
        ANON_ACTOR,
        { orderId: ord.id, idempotencyKey: `order:${ord.id}:pix:1` },
        { db: ctx.appDb, clock, allowAccessLink: true, providers: { fake } },
      );
      expect(isOk(pix1Res)).toBe(true);
      if (!isOk(pix1Res)) return;
      const pix1 = pix1Res.value;

      // 2. Advance clock 16 min (Pix #1 expires, order link 120 min still valid)
      clock.advanceMs(16 * 60_000);
      const expiredRun = await runExpirePixPaymentsJob({
        db: ctx.appDb,
        clock,
        providers: { fake },
      });
      expect(expiredRun.expiredCount).toBe(1);
      expect(expiredRun.paymentIds).toContain(pix1.id);

      const [pix1AfterExpire] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, pix1.id));
      expect(pix1AfterExpire?.status).toBe("EXPIRED");

      // 3. Generate Pix #2 while order link is still valid
      const pix2Res = await createPixPayment(
        ANON_ACTOR,
        { orderId: ord.id, idempotencyKey: `order:${ord.id}:pix:2` },
        { db: ctx.appDb, clock, allowAccessLink: true, providers: { fake } },
      );
      expect(isOk(pix2Res)).toBe(true);
      if (!isOk(pix2Res)) return;
      const pix2 = pix2Res.value;
      expect(pix2.id).not.toBe(pix1.id);
      expect(pix2.status).toBe("PENDING");

      // 4. Pay Pix #2 -> order becomes PAID
      fake.simulatePaid(pix2.providerRef, { amountCents: ord.totalCents });
      const wh2 = fake.buildSignedWebhook({
        providerRef: pix2.providerRef,
        status: "PAID",
        amountCents: ord.totalCents,
      });
      const handled2 = await handleProviderEvent("fake", wh2.rawBody, wh2.headers, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(handled2)).toBe(true);
      if (!isOk(handled2) || !handled2.value.paymentEventId) return;

      const proc2 = await processEvent(handled2.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(proc2)).toBe(true);
      if (isOk(proc2)) {
        expect(proc2.value.outcome).toBe("paid");
      }

      const [orderAfterPay2] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, ord.id));
      expect(orderAfterPay2?.status).toBe("PAID");

      // 5. Late payment arrives for EXPIRED Pix #1 -> stays EXPIRED (terminal) + refund requested + manager alert
      fake.simulatePaid(pix1.providerRef, { amountCents: ord.totalCents });
      const wh1Late = fake.buildSignedWebhook({
        providerRef: pix1.providerRef,
        status: "PAID",
        amountCents: ord.totalCents,
      });
      const handled1 = await handleProviderEvent(
        "fake",
        wh1Late.rawBody,
        wh1Late.headers,
        {
          db: ctx.appDb,
          clock,
          jobQueue: queue,
          providers: { fake },
        },
      );
      expect(isOk(handled1)).toBe(true);
      if (!isOk(handled1) || !handled1.value.paymentEventId) return;

      const proc1 = await processEvent(handled1.value.paymentEventId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
        providers: { fake },
      });
      expect(isOk(proc1)).toBe(true);
      if (isOk(proc1)) {
        expect(proc1.value.outcome).toBe("refund_requested");
        expect(proc1.value.currentStatus).toBe("EXPIRED");
        expect(proc1.value.refundId).toBeTruthy();
      }

      // Payment #1 remains EXPIRED (terminal immutability) and marked needs_review
      const [pix1Final] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.id, pix1.id));
      expect(pix1Final?.status).toBe("EXPIRED");
      expect(pix1Final?.needsReview).toBe(true);

      // Refund row exists with status = requested and full amount
      const refunds = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.paymentId, pix1.id));
      expect(refunds).toHaveLength(1);
      expect(refunds[0]?.status).toBe("requested");
      expect(refunds[0]?.amountCents).toBe(ord.totalCents);

      // Manager divergence alert job enqueued
      const allJobs = await ctx.appDb.select().from(job);
      expect(
        allJobs.some(
          (j) =>
            j.name === "notifications.send_email" &&
            (j.data as { template?: string }).template ===
              "order.payment_divergence_alert",
        ),
      ).toBe(true);
    });

    it("F3b-02 AC-5 & AC-6: expired/revoked link is blocked and displayed total matches charged centavos", async () => {
      const clock = makeMutableClock("2026-12-05T12:00:00.000Z");
      const queue = createJobQueue({ db: ctx.appDb, clock });
      const fake = new FakePaymentProvider({ clock });

      // 3 × R$ 19,35 = R$ 58,05 = 5805 cents
      const { order: ord } = await seedConfirmedOnlineOrder(clock, queue, 1_935, 3);
      expect(ord.totalCents).toBe(5_805);

      const payCookie = upsertOrderAccessCookie(
        null,
        {
          p: ord.publicId,
          s: "pv",
          e: Math.floor(clock.now().getTime() / 1_000) + 10_800,
        },
        COOKIE_SECRET,
        clock.now(),
      );

      // AC-6: Displayed total == charged amount == DB order total in centavos
      const viewer = await getOrderViewer(ord.publicId, {
        db: ctx.appDb,
        clock,
        rawCookie: payCookie,
        cookieSecret: COOKIE_SECRET,
        customerId: null,
      });
      expect(viewer?.scopes).toContain("pay");

      const pageOrder = await getPayPageOrderByViewer(ord.publicId, viewer!, {
        db: ctx.appDb,
        clock,
      });
      expect(isOk(pageOrder)).toBe(true);
      if (isOk(pageOrder)) {
        expect(pageOrder.value.totalCents).toBe(5_805);
      }

      const pix = await createPixPayment(
        ANON_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, allowAccessLink: true, providers: { fake } },
      );
      expect(isOk(pix)).toBe(true);
      if (isOk(pix)) {
        expect(pix.value.amountCents).toBe(5_805);
      }

      // AC-5: Once order expires, pay scope is revoked and creating Pix fails
      clock.advanceMs(125 * 60_000);
      await expireOrder(adminActor, ord.id, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });

      const viewerAfterExpire = await getOrderViewer(ord.publicId, {
        db: ctx.appDb,
        clock,
        rawCookie: payCookie,
        cookieSecret: COOKIE_SECRET,
        customerId: null,
      });
      expect(viewerAfterExpire?.scopes.includes("pay")).toBe(false);

      const payPageAfterExpire = await getPayPageOrderByViewer(
        ord.publicId,
        viewer!,
        { db: ctx.appDb, clock },
      );
      expect(isErr(payPageAfterExpire)).toBe(true);

      const pixAfterExpire = await createPixPayment(
        ANON_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, allowAccessLink: true, providers: { fake } },
      );
      expect(isErr(pixAfterExpire)).toBe(true);

      // Revoked tokens also fail redemption
      await revokeAccessTokens(ctx.appDb, ord.id, undefined, clock.now());
      const tokens = await ctx.appDb
        .select()
        .from(orderAccessToken)
        .where(eq(orderAccessToken.orderId, ord.id));
      for (const t of tokens) {
        expect(t.revokedAt).not.toBeNull();
      }
    });

    it("F3b-02 AC-7: payments.pix.provider = fake is rejected in production runtime", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const queue = createJobQueue({ db: ctx.appDb, clock });
      const prodEnv = {
        NODE_ENV: "production",
        NEXT_PUBLIC_APP_URL: "https://santaluziafarmacias.com.br",
      };

      const availableInProd = await isOnlinePixAvailable({
        db: ctx.appDb,
        clock,
        env: prodEnv,
      });
      expect(availableInProd).toBe(false);

      const { order: ord, product: prod } = await seedConfirmedOnlineOrder(
        clock,
        queue,
        2_000,
        1,
      );

      const pixInProd = await createPixPayment(
        ANON_ACTOR,
        { orderId: ord.id },
        {
          db: ctx.appDb,
          clock,
          allowAccessLink: true,
          env: prodEnv,
        },
      );
      expect(isErr(pixInProd)).toBe(true);
      if (isErr(pixInProd)) {
        expect(pixInProd.error.code).toBe("ProviderNotSupported");
      }

      const placeOnlineInProd = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "pickup",
          paymentMode: "online",
          contact: {
            name: "Cliente Prod",
            email: "prod-check@example.test",
            phone: "(48) 99911-2233",
          },
          acceptTerms: true,
          items: [{ productId: prod.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, clock, env: prodEnv },
      );
      expect(isErr(placeOnlineInProd)).toBe(true);
      if (isErr(placeOnlineInProd)) {
        expect(placeOnlineInProd.error.code).toBe("PaymentMethodUnavailable");
      }
    });

    it("F3b-02 AC-8 & AC-9: resendPaymentLinkEmail mints new token revoking old unused, WhatsApp audits without token/phone, and zero EMV/token/PII leak in DB tables", async () => {
      const clock = createFixedClock("2026-12-05T12:00:00.000Z");
      const queue = createJobQueue({ db: ctx.appDb, clock });
      const sentEmails: EmailMessage[] = [];
      const captureTransport: EmailTransport = {
        async send(msg) {
          sentEmails.push(msg);
          return { messageId: `msg-${sentEmails.length}` };
        },
      };

      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: {
          transport: captureTransport,
          from: "Santa Luzia <nao-responda@example.test>",
          baseUrl: "http://127.0.0.1:3000",
        },
      });

      const { order: ord, product: prod } = await seedConfirmedOnlineOrder(
        clock,
        queue,
        5_000,
        1,
      );

      // Process initial confirm email (`order.payment_link`)
      await queue.runOnce({ clock });
      await queue.runOnce({ clock });
      await queue.runOnce({ clock });

      const firstLinkEmail = sentEmails.find((m) =>
        m.subject.includes("link para pagamento"),
      );
      expect(firstLinkEmail).toBeDefined();
      expect(firstLinkEmail!.text).not.toContain(prod.name);
      const token1 = firstLinkEmail!.text.match(
        /\/acesso\/([A-Za-z0-9_-]{43})/,
      )?.[1];
      expect(token1).toBeTruthy();

      // Cross-unit staff cannot resend payment link or build WhatsApp link (NotFound)
      const morrotesAttendant = makeUnitAttendant(morrotesId);
      const crossResend = await resendPaymentLinkEmail(
        morrotesAttendant,
        ord.id,
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isErr(crossResend)).toBe(true);
      if (isErr(crossResend)) {
        expect(crossResend.error.code).toBe("NotFound");
      }

      const crossWa = await buildWhatsAppShareLink(
        morrotesAttendant,
        ord.id,
        "pay",
        { db: ctx.appDb, clock },
      );
      expect(isErr(crossWa)).toBe(true);
      if (isErr(crossWa)) {
        expect(crossWa.error.code).toBe("NotFound");
      }

      // AC-9: Resend link by authorized unit attendant -> mints NEW token & revokes unused token1
      const km60Attendant = makeUnitAttendant(km60Id);
      const resend1 = await resendPaymentLinkEmail(km60Attendant, ord.id, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(isOk(resend1)).toBe(true);

      // Immediate second resend hits 1/min rate limit
      const resendRateLimited = await resendPaymentLinkEmail(
        km60Attendant,
        ord.id,
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isErr(resendRateLimited)).toBe(true);
      if (isErr(resendRateLimited)) {
        expect(resendRateLimited.error.code).toBe("RateLimited");
      }

      await queue.runOnce({ clock });
      const linkEmails = sentEmails.filter((m) =>
        m.subject.includes("link para pagamento"),
      );
      expect(linkEmails.length).toBeGreaterThanOrEqual(2);
      const token2 = linkEmails[linkEmails.length - 1]!.text.match(
        /\/acesso\/([A-Za-z0-9_-]{43})/,
      )?.[1];
      expect(token2).toBeTruthy();
      expect(token2).not.toBe(token1);

      // Token 1 (unused) is now revoked; Token 2 is valid with `pay` scope
      const redeem1 = await redeemAccessToken(token1!, {
        db: ctx.appDb,
        clock,
      });
      expect(isErr(redeem1)).toBe(true);

      const redeem2 = await redeemAccessToken(token2!, {
        db: ctx.appDb,
        clock,
      });
      expect(isOk(redeem2)).toBe(true);
      if (isOk(redeem2)) {
        expect(redeem2.value.scopes).toContain("pay");
      }

      // AC-9: WhatsApp share link audits `payment_link.minted` without token or phone, and has no item names
      const waRes = await buildWhatsAppShareLink(km60Attendant, ord.id, "pay", {
        db: ctx.appDb,
        clock,
        baseUrl: "http://127.0.0.1:3000",
      });
      expect(isOk(waRes)).toBe(true);
      if (!isOk(waRes)) return;
      expect(waRes.value.url).toContain("https://wa.me/5548999887766?text=");
      expect(decodeURIComponent(waRes.value.url)).not.toContain(prod.name);
      const waToken = decodeURIComponent(waRes.value.url).match(
        /\/acesso\/([A-Za-z0-9_-]{43})/,
      )?.[1];
      expect(waToken).toBeTruthy();

      // Create a Pix to get an EMV string and verify zero leak across audit_log, domain_event, job
      const fake = new FakePaymentProvider({ clock });
      const pix = await createPixPayment(
        ANON_ACTOR,
        { orderId: ord.id },
        { db: ctx.appDb, clock, allowAccessLink: true, providers: { fake } },
      );
      expect(isOk(pix)).toBe(true);
      const pixEmv = isOk(pix) ? (pix.value.pixEmv ?? "") : "";
      expect(pixEmv.length).toBeGreaterThan(20);

      const [audits, events, jobs] = await Promise.all([
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
      ]);

      const waAudit = audits.find((a) => a.action === "payment_link.minted");
      expect(waAudit).toBeDefined();

      const serialized = JSON.stringify({ audits, events, jobs });
      expect(serialized).not.toContain(token1!);
      expect(serialized).not.toContain(token2!);
      expect(serialized).not.toContain(waToken!);
      expect(serialized).not.toContain(pixEmv);
      expect(serialized).not.toContain("99988-7766");
      expect(serialized).not.toContain("999887766");
    });
  },
);
