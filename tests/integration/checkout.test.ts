import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireOrderEmailHandler } from "@/app/_composition/jobs";
import { auditLog, domainEvent } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import type { Clock } from "@/lib/time";
import {
  createCategory,
  createProduct,
  publishProduct,
  unpublishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import type { CustomerActor, StaffActor } from "@/modules/identity/dto";
import { ANON_ACTOR } from "@/modules/identity/queries";
import { applyStock } from "@/modules/inventory/commands";
import { stockReservation } from "@/modules/inventory/schema";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import { placeOrder } from "@/modules/orders/commands";
import {
  getOrderViewer,
  quoteCart,
} from "@/modules/orders/queries";
import { order, orderItem } from "@/modules/orders/schema";
import { consent } from "@/modules/privacy/schema";
import { setSetting } from "@/modules/settings/commands";
import { resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_COOKIE_SECRET =
  "integration-test-f3a03-checkout-cookie-secret-32-chars!!";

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
    name: "Cliente Logado",
    email: "logado@example.test",
    emailVerified: true,
  };
}

async function setStoreEnabled(ctx: IntegrationDbContext, enabled: boolean) {
  await ctx.migratorPool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', $1::jsonb, 1)
     ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = $1::jsonb`,
    [JSON.stringify(enabled)],
  );
}

async function seedCheckoutFixture(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  options?: {
    unitSlug?: "km60" | "morrotes";
    priceCents?: number;
    onHand?: number;
    maxPerCart?: number;
  },
) {
  const unitSlug = options?.unitSlug ?? "km60";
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

  await setStoreEnabled(ctx, true);
  await setSetting(admin, "checkout.enabled", true, {
    unitId,
    db: ctx.appDb,
  });

  const cat = await createCategory(
    admin,
    {
      name: `Perfumaria ${randomUUID().slice(0, 6)}`,
      sellable: true,
      requiresReview: false,
      published: true,
    },
    { db: ctx.appDb },
  );
  if (isErr(cat)) throw new Error(cat.error.message);

  const prod = await createProduct(
    admin,
    {
      name: "Protetor Solar FPS 50",
      description:
        "Protetor solar facial com toque seco e alta proteção UVA/UVB para uso diário.",
      categoryId: cat.value.id,
      maxPerCart: options?.maxPerCart ?? 5,
    },
    { db: ctx.appDb },
  );
  if (isErr(prod)) throw new Error(prod.error.message);

  const priceRes = await updateProductPrice(
    admin,
    { productId: prod.value.id, priceCents: options?.priceCents ?? 4990 },
    { db: ctx.appDb },
  );
  if (isErr(priceRes)) throw new Error(priceRes.error.message);

  await ctx.migratorPool.query(
    `INSERT INTO "product_image" ("product_id", "storage_key", "width", "height", "alt", "sort", "is_primary")
     VALUES ($1, $2, 800, 800, 'Protetor Solar FPS 50', 0, true)`,
    [prod.value.id, `products/${prod.value.id}/primary.webp`],
  );

  const pubRes = await publishProduct(
    admin,
    { productId: prod.value.id },
    { db: ctx.appDb },
  );
  if (isErr(pubRes)) throw new Error(pubRes.error.message);

  await applyStock(ctx.appDb, {
    unitId,
    productId: prod.value.id,
    newOnHand: options?.onHand ?? 10,
    reason: "MANUAL_EDIT",
    actorId: admin.id,
  });

  return { unitId, unitSlug, productId: prod.value.id };
}

describe.skipIf(!hasDatabase)(
  "F3a-03 Cart quoting and checkout (integration)",
  () => {
    let ctx: IntegrationDbContext;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      process.env.ORDER_ACCESS_COOKIE_SECRET = TEST_COOKIE_SECRET;
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    afterAll(async () => {
      if (ctx) {
        await ctx.cleanup();
      }
    });

    it("AC-1: tampered client price is ignored; order uses authoritative server price and does not reserve stock", async () => {
      const admin = makeStaff("admin", []);
      const { unitSlug, productId } = await seedCheckoutFixture(ctx, admin, {
        priceCents: 4990,
        onHand: 8,
      });

      let issuedCookie: string | null = null;
      const res = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Ana Cliente",
            email: "ana@example.test",
            phone: "(48) 99999-1111",
          },
          acceptTerms: true,
          items: [{ productId, qty: 2, priceCents: 1 }], // tampered price!
          totalCents: 2,
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
          onSetAccessCookie: (c) => {
            issuedCookie = c;
          },
        },
      );

      expect(isOk(res)).toBe(true);
      if (!isOk(res)) return;

      const [savedOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, res.value.orderId));
      expect(savedOrder?.status).toBe("PENDING_CONFIRMATION");
      expect(savedOrder?.totalCents).toBe(9980);

      const savedItems = await ctx.appDb
        .select()
        .from(orderItem)
        .where(eq(orderItem.orderId, res.value.orderId));
      expect(savedItems[0]?.unitPriceCents).toBe(4990);
      expect(savedItems[0]?.lineTotalCents).toBe(9980);

      // ADR-011: zero stock reservation on checkout
      const reservations = await ctx.appDb.select().from(stockReservation);
      expect(reservations).toHaveLength(0);

      // Signed `sl_oa` cookie grants `view` access to `/pedido/[publicId]`
      expect(issuedCookie).toBeTruthy();
      const viewer = await getOrderViewer(res.value.publicId, {
        db: ctx.appDb,
        rawCookie: issuedCookie,
        cookieSecret: TEST_COOKIE_SECRET,
        customerId: null,
      });
      expect(viewer?.scopes).toEqual(["view"]);
      expect(viewer?.orderId).toBe(res.value.orderId);
    });

    it("AC-2: repeated placeOrder with same idempotencyKey returns the same order without creating a second one", async () => {
      const admin = makeStaff("admin", []);
      const { unitSlug, productId } = await seedCheckoutFixture(ctx, admin);
      const clock: Clock = { now: () => new Date("2026-12-04T15:00:00Z") };
      const idemKey = randomUUID();

      const payload = {
        unitSlug,
        fulfillmentType: "pickup" as const,
        paymentMode: "pay_at_store" as const,
        contact: {
          name: "Carlos Cliente",
          email: "carlos@example.test",
          phone: "(48) 99999-2222",
        },
        acceptTerms: true,
        items: [{ productId, qty: 1 }],
        idempotencyKey: idemKey,
      };

      const first = await placeOrder(payload, {
        db: ctx.appDb,
        actor: ANON_ACTOR,
        clock,
        cookieSecret: TEST_COOKIE_SECRET,
      });
      const second = await placeOrder(payload, {
        db: ctx.appDb,
        actor: ANON_ACTOR,
        clock,
        cookieSecret: TEST_COOKIE_SECRET,
      });

      expect(isOk(first)).toBe(true);
      expect(isOk(second)).toBe(true);
      if (!isOk(first) || !isOk(second)) return;

      expect(second.value.orderId).toBe(first.value.orderId);
      expect(second.value.publicId).toBe(first.value.publicId);

      const allOrders = await ctx.appDb.select().from(order);
      expect(allOrders).toHaveLength(1);

      // Consent should not be duplicated on idempotent replay
      const consents = await ctx.appDb.select().from(consent);
      expect(consents).toHaveLength(2); // terms + privacy once
    });

    it("AC-3: unpublished or out-of-stock product between cart and checkout generates warning and blocks submission", async () => {
      const admin = makeStaff("admin", []);
      const { unitSlug, productId } = await seedCheckoutFixture(ctx, admin, {
        onHand: 3,
        maxPerCart: 5,
      });

      // Initially valid quote with maxQty = min(available=3, maxPerCart=5) = 3
      const initialQuote = await quoteCart(
        { unitSlug, items: [{ productId, qty: 2 }] },
        { db: ctx.appDb },
      );
      expect(isOk(initialQuote)).toBe(true);
      if (isOk(initialQuote)) {
        expect(initialQuote.value.canCheckout).toBe(true);
        expect(initialQuote.value.lines[0]?.maxQty).toBe(3);
      }

      // Unpublish product before checkout
      await unpublishProduct(admin, { productId }, { db: ctx.appDb });

      const afterQuote = await quoteCart(
        { unitSlug, items: [{ productId, qty: 2 }] },
        { db: ctx.appDb },
      );
      expect(isOk(afterQuote)).toBe(true);
      if (isOk(afterQuote)) {
        expect(afterQuote.value.canCheckout).toBe(false);
        expect(
          afterQuote.value.warnings.some((w) => w.code === "PRODUCT_REMOVED"),
        ).toBe(true);
      }

      const blocked = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Beatriz Cliente",
            email: "beatriz@example.test",
            phone: "(48) 99999-3333",
          },
          acceptTerms: true,
          items: [{ productId, qty: 2 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: ANON_ACTOR },
      );
      expect(isErr(blocked)).toBe(true);
      if (isErr(blocked)) {
        expect(blocked.error.code).toBe("CartChanged");
      }
    });

    it("AC-4: rejects checkout without terms acceptance; records versioned consent for guest and customer when accepted", async () => {
      const admin = makeStaff("admin", []);
      const { unitSlug, productId } = await seedCheckoutFixture(ctx, admin);

      await setSetting(admin, "legal.termsVersion", "v2.1", { db: ctx.appDb });
      await setSetting(admin, "legal.privacyVersion", "v3.0", {
        db: ctx.appDb,
      });

      // Without acceptance -> rejected
      const rejected = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Sem Aceite",
            email: "semaceite@example.test",
            phone: "(48) 99999-4444",
          },
          acceptTerms: false,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: ANON_ACTOR },
      );
      expect(isErr(rejected)).toBe(true);
      expect(await ctx.appDb.select().from(consent)).toHaveLength(0);

      // Guest with acceptance -> records guest consent with current versions
      const guestRes = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Convidado Aceite",
            email: "convidado@example.test",
            phone: "(48) 99999-4444",
          },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: ANON_ACTOR },
      );
      expect(isOk(guestRes)).toBe(true);
      if (!isOk(guestRes)) return;

      const guestConsents = await ctx.appDb
        .select()
        .from(consent)
        .where(eq(consent.subjectRef, guestRes.value.orderId));
      expect(guestConsents).toHaveLength(2);
      expect(
        guestConsents.find((c) => c.purpose === "terms")?.documentVersion,
      ).toBe("v2.1");
      expect(
        guestConsents.find((c) => c.purpose === "privacy")?.documentVersion,
      ).toBe("v3.0");
      expect(guestConsents.every((c) => c.subjectType === "guest")).toBe(true);

      // Customer with acceptance -> records customer consent
      const customer = makeCustomer();
      await ctx.migratorPool.query(
        `INSERT INTO "customer_user" ("id", "name", "email", "email_verified")
         VALUES ($1, $2, $3, true)`,
        [customer.id, customer.name, customer.email],
      );
      const custRes = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: customer.name,
            email: customer.email,
            phone: "(48) 99999-5555",
          },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: customer },
      );
      expect(isOk(custRes)).toBe(true);
      const custConsents = await ctx.appDb
        .select()
        .from(consent)
        .where(eq(consent.subjectRef, customer.id));
      expect(custConsents).toHaveLength(2);
      expect(custConsents.every((c) => c.subjectType === "customer")).toBe(
        true,
      );
    });

    it("AC-5: exceeding maxOpenPerCustomer is rejected clearly; 6th attempt in 10 min per IP returns RateLimited (429)", async () => {
      const admin = makeStaff("admin", []);
      const { unitSlug, productId } = await seedCheckoutFixture(ctx, admin);
      await setSetting(admin, "orders.maxOpenPerCustomer", 2, {
        db: ctx.appDb,
      });

      const clock: Clock = { now: () => new Date("2026-12-04T15:00:00Z") };

      // 2 open orders succeed for same email
      for (let i = 0; i < 2; i += 1) {
        const okRes = await placeOrder(
          {
            unitSlug,
            fulfillmentType: "pickup",
            paymentMode: "pay_at_store",
            contact: {
              name: "Limite Cliente",
              email: "limite@example.test",
              phone: "(48) 99999-6666",
            },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
          },
          { db: ctx.appDb, actor: ANON_ACTOR, clock },
        );
        expect(isOk(okRes)).toBe(true);
      }

      // 3rd open order -> rejected by maxOpenPerCustomer
      const thirdRes = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Limite Cliente",
            email: "limite@example.test",
            phone: "(48) 99999-6666",
          },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: ANON_ACTOR, clock },
      );
      expect(isErr(thirdRes)).toBe(true);
      if (isErr(thirdRes)) {
        expect(thirdRes.error.message).toContain("Limite de pedidos em aberto");
      }

      // IP rate limit: 5 attempts succeed, 6th within 10 min -> RateLimited
      const sharedIp = "203.0.113.55";
      for (let i = 0; i < 5; i += 1) {
        const res = await placeOrder(
          {
            unitSlug,
            fulfillmentType: "pickup",
            paymentMode: "pay_at_store",
            contact: {
              name: `User ${i}`,
              email: `ip-user-${i}@example.test`,
              phone: "(48) 99999-7777",
            },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
          },
          { db: ctx.appDb, actor: ANON_ACTOR, clock, clientIp: sharedIp },
        );
        expect(isOk(res)).toBe(true);
      }

      const sixth = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "User 6",
            email: "ip-user-6@example.test",
            phone: "(48) 99999-7777",
          },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: ANON_ACTOR, clock, clientIp: sharedIp },
      );
      expect(isErr(sixth)).toBe(true);
      if (isErr(sixth)) {
        expect(sixth.error.code).toBe("RateLimited");
      }
    });

    it("AC-6: unit temporarilyClosed, checkout.enabled = false, and store.enabled = false all block checkout with clear explanation", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, unitSlug, productId } = await seedCheckoutFixture(
        ctx,
        admin,
      );

      const basePayload = () => ({
        unitSlug,
        fulfillmentType: "pickup" as const,
        paymentMode: "pay_at_store" as const,
        contact: {
          name: "Teste Bloqueio",
          email: "bloqueio@example.test",
          phone: "(48) 99999-8888",
        },
        acceptTerms: true,
        items: [{ productId, qty: 1 }],
        idempotencyKey: randomUUID(),
      });

      // 1. unit.temporarilyClosed = true
      await setSetting(admin, "unit.temporarilyClosed", true, {
        unitId,
        db: ctx.appDb,
      });
      const closedRes = await placeOrder(basePayload(), {
        db: ctx.appDb,
        actor: ANON_ACTOR,
      });
      expect(isErr(closedRes)).toBe(true);
      if (isErr(closedRes)) {
        expect(closedRes.error.code).toBe("CheckoutDisabled");
        expect(closedRes.error.message).toContain("fechada temporariamente");
      }
      await setSetting(admin, "unit.temporarilyClosed", false, {
        unitId,
        db: ctx.appDb,
      });

      // 2. checkout.enabled = false
      await setSetting(admin, "checkout.enabled", false, {
        unitId,
        db: ctx.appDb,
      });
      const checkoutOffRes = await placeOrder(basePayload(), {
        db: ctx.appDb,
        actor: ANON_ACTOR,
      });
      expect(isErr(checkoutOffRes)).toBe(true);
      if (isErr(checkoutOffRes)) {
        expect(checkoutOffRes.error.code).toBe("CheckoutDisabled");
      }
      await setSetting(admin, "checkout.enabled", true, {
        unitId,
        db: ctx.appDb,
      });

      // 3. store.enabled = false
      await setStoreEnabled(ctx, false);
      const quoteStoreOff = await quoteCart(
        { unitSlug, items: [{ productId, qty: 1 }] },
        { db: ctx.appDb },
      );
      expect(isOk(quoteStoreOff)).toBe(true);
      if (isOk(quoteStoreOff)) {
        expect(quoteStoreOff.value.canCheckout).toBe(false);
        expect(quoteStoreOff.value.unit.storeEnabled).toBe(false);
        expect(
          quoteStoreOff.value.warnings.some((w) => w.code === "STORE_DISABLED"),
        ).toBe(true);
      }

      const storeOffRes = await placeOrder(basePayload(), {
        db: ctx.appDb,
        actor: ANON_ACTOR,
      });
      expect(isErr(storeOffRes)).toBe(true);
      if (isErr(storeOffRes)) {
        expect(storeOffRes.error.code).toBe("CheckoutDisabled");
      }
    });

    it("AC-7: filled honeypot field is rejected silently with generic error and creates no order", async () => {
      const admin = makeStaff("admin", []);
      const { unitSlug, productId } = await seedCheckoutFixture(ctx, admin);

      const botRes = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Bot Name",
            email: "bot@example.test",
            phone: "(48) 99999-9999",
          },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          website: "https://spam.example.com",
        },
        { db: ctx.appDb, actor: ANON_ACTOR },
      );

      expect(isErr(botRes)).toBe(true);
      if (isErr(botRes)) {
        expect(botRes.error.message.toLowerCase()).not.toContain("honeypot");
        expect(botRes.error.message.toLowerCase()).not.toContain("bot");
        expect(botRes.error.message.toLowerCase()).not.toContain("website");
      }
      expect(await ctx.appDb.select().from(order)).toHaveLength(0);
    });

    it("AC-9: no PII or customerNote leaks into logs, domain_event, audit_log, or job payloads", async () => {
      const admin = makeStaff("admin", []);
      const { unitSlug, productId } = await seedCheckoutFixture(ctx, admin);

      const logLines: string[] = [];
      const logger = createLogger({
        level: "info",
        destination: new Writable({
          write(chunk, _enc, cb) {
            logLines.push(chunk.toString("utf8"));
            cb();
          },
        }),
      });
      const transport = new MemoryTransport();
      const queue = createJobQueue({ db: ctx.appDb, logger });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        sendEmailDeps: {
          transport,
          from: "Santa Luzia <nao-responda@example.test>",
          baseUrl: "https://loja.example.test",
          logger,
        },
      });

      const sensitiveName = "Fernanda Privada";
      const sensitiveEmail = "fernanda.privada@example.test";
      const sensitivePhone = "(48) 98877-6655";
      const sensitiveNote = "OBSERVACAO_SECRETA_NAO_LOGAR_98765";

      const res = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: sensitiveName,
            email: sensitiveEmail,
            phone: sensitivePhone,
          },
          note: sensitiveNote,
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, actor: ANON_ACTOR, jobQueue: queue },
      );
      expect(isOk(res)).toBe(true);

      await queue.runOnce({ db: ctx.appDb, maxJobs: 10 });

      const [audits, events, jobs] = await Promise.all([
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
      ]);

      const serialized = JSON.stringify({ audits, events, jobs, logLines });
      expect(serialized).not.toContain(sensitiveName);
      expect(serialized).not.toContain(sensitiveEmail);
      expect(serialized).not.toContain(sensitivePhone);
      expect(serialized).not.toContain(sensitiveNote);
    });
  },
);
