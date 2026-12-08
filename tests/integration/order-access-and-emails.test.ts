import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireOrderEmailHandler } from "@/app/_composition/jobs";
import { GET as redeemAccessRoute } from "@/app/acesso/[token]/route";
import { ORDER_ACCESS_COOKIE_NAME } from "@/lib/auth-constants";
import { auditLog, domainEvent } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import { upsertOrderAccessCookie } from "@/lib/signed-cookie";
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
import { enqueueOrderEmail } from "@/modules/notifications/commands";
import { MemoryTransport } from "@/modules/notifications/transport";
import {
  buildWhatsAppShareLink,
  cancelOrderByViewer,
  confirmOrder,
  createOrder,
  mintAccessToken,
  redeemAccessToken,
  rejectOrder,
  VIEW_TOKEN_TTL_MS,
} from "@/modules/orders/commands";
import {
  getOrderViewer,
  getPublicOrderByViewer,
} from "@/modules/orders/queries";
import { orderAccessToken } from "@/modules/orders/schema";
import { setSetting } from "@/modules/settings/commands";
import { makeOrder, makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_COOKIE_SECRET =
  "integration-test-order-access-cookie-secret-32-chars!!";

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

async function seedUnitAndProduct(ctx: IntegrationDbContext, admin: StaffActor) {
  const unitRow = await makeUnitWithProfile(ctx);
  await ctx.migratorPool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1)
     ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'true'::jsonb`,
  );
  await setSetting(admin, "checkout.enabled", true, {
    unitId: unitRow.id,
    db: ctx.appDb,
  });
  await setSetting(admin, "orders.notifyEmails", ["unidade@example.test"], {
    unitId: unitRow.id,
    db: ctx.appDb,
  });

  const cat = await createCategory(
    admin,
    {
      name: `Higiene ${randomUUID().slice(0, 6)}`,
      sellable: true,
      published: true,
      requiresReview: false,
    },
    { db: ctx.appDb },
  );
  if (isErr(cat)) throw new Error(cat.error.message);

  const prod = await createProduct(
    admin,
    {
      name: "Sabonete Liquido 250ml",
      description:
        "Sabonete líquido suave para higiene diária em testes de integração de pedidos.",
      categoryId: cat.value.id,
      maxPerCart: 10,
    },
    { db: ctx.appDb },
  );
  if (isErr(prod)) throw new Error(prod.error.message);

  await ctx.appDb.insert(productImage).values({
    productId: prod.value.id,
    storageKey: `products/${prod.value.id}/primary.webp`,
    width: 800,
    height: 800,
    alt: "Imagem sintética",
    sort: 0,
    isPrimary: true,
  });

  await updateProductPrice(
    admin,
    { productId: prod.value.id, priceCents: 1800 },
    { db: ctx.appDb },
  );
  const pub = await publishProduct(
    admin,
    { productId: prod.value.id },
    { db: ctx.appDb },
  );
  if (isErr(pub)) throw new Error(pub.error.message);
  await applyStock(ctx.appDb, {
    unitId: unitRow.id,
    productId: prod.value.id,
    newOnHand: 10,
    reason: "MANUAL_EDIT",
    actorId: admin.id,
  });

  return { unitId: unitRow.id, productId: prod.value.id };
}

describe.skipIf(!hasDatabase)(
  "F3a-02 Order access tokens, signed cookie, public tracking, and transactional emails (integration)",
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

    it("F3a-02 AC-1, AC-6, AC-7: cleartext token NEVER appears in DB/logs; dedupe & unused token revocation work", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);

      const transport = new MemoryTransport();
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

      const created = await createOrder(
        ANON_ACTOR,
        {
          unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "João Cliente",
            email: "joao@example.test",
            phone: "(48) 99999-1234",
          },
          items: [{ productId, quantity: 2 }],
          idempotencyKey: "idem-f3a02-ac1",
        },
        { db: ctx.appDb, jobQueue: queue },
      );
      expect(isOk(created)).toBe(true);
      if (!isOk(created)) return;

      // AC-6: duplicate dedupeKey is ignored
      const dup = await enqueueOrderEmail(
        ctx.appDb,
        { template: "order.received", orderId: created.value.id, revision: 0 },
        queue,
      );
      expect(dup.deduped).toBe(true);

      // Process jobs -> customer received + staff_new sent
      const run = await queue.runOnce({ db: ctx.appDb, maxJobs: 10 });
      expect(run.succeeded).toBe(2);
      expect(transport.sent).toHaveLength(2);

      const customerEmail = transport.sent.find(
        (m) => m.to === "joao@example.test",
      );
      expect(customerEmail).toBeDefined();
      // AC-7: no product name in email body
      expect(customerEmail!.text).not.toContain("Sabonete Liquido");

      const tokenMatch = customerEmail!.text.match(/\/acesso\/([A-Za-z0-9_-]{43})/);
      expect(tokenMatch?.[1]).toBeTruthy();
      const rawToken = tokenMatch![1]!;

      // AC-1: cleartext token NEVER appears in any table or log line
      const [tokens, jobs, audits, events] = await Promise.all([
        ctx.appDb.select().from(orderAccessToken),
        ctx.appDb.select().from(job),
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
      ]);
      const dump = JSON.stringify({ tokens, jobs, audits, events, logLines });
      expect(dump).not.toContain(rawToken);

      // AC-6: re-minting same email:* label revokes previous UNUSED token
      const secondMint = await mintAccessToken(ctx.appDb, created.value.id, {
        scopes: ["view"],
        ttlMs: VIEW_TOKEN_TTL_MS,
        label: "email:order.received",
      });
      expect(isErr(await redeemAccessToken(rawToken, { db: ctx.appDb }))).toBe(
        true,
      );
      expect(
        isOk(await redeemAccessToken(secondMint.rawToken, { db: ctx.appDb })),
      ).toBe(true);
    });

    it("F3a-02 AC-2, AC-3, AC-5, AC-8, AC-9, AC-12: viewer isolation, public DTO shape, pay DB guard, cancel & revoke", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const attendant = makeStaff("attendant", [unitId]);

      const ordA = await makeOrder(ctx, { unitId, productId, quantity: 2 });
      const ordB = await makeOrder(ctx, { unitId, productId, quantity: 1 });

      const mintedA = await mintAccessToken(ctx.appDb, ordA.id, {
        scopes: ["view", "pay"],
        ttlMs: VIEW_TOKEN_TTL_MS,
        label: "checkout",
      });

      const redeemed = await redeemAccessToken(mintedA.rawToken, {
        db: ctx.appDb,
      });
      expect(isOk(redeemed)).toBe(true);

      const now = new Date();
      const cookieA = upsertOrderAccessCookie(
        null,
        {
          p: ordA.publicId,
          s: "pv",
          e: Math.floor(now.getTime() / 1_000) + 3600,
        },
        TEST_COOKIE_SECRET,
        now,
      );

      // AC-3: cookie for Order A cannot open Order B (IDOR)
      const viewerB = await getOrderViewer(ordB.publicId, {
        db: ctx.appDb,
        rawCookie: cookieA,
        cookieSecret: TEST_COOKIE_SECRET,
        customerId: null,
      });
      expect(viewerB).toBeNull();

      // AC-12: cookie has `pv`, but order A is PENDING_CONFIRMATION (not AWAITING_PAYMENT) -> `pay` stripped
      const viewerA = await getOrderViewer(ordA.publicId, {
        db: ctx.appDb,
        rawCookie: cookieA,
        cookieSecret: TEST_COOKIE_SECRET,
        customerId: null,
      });
      expect(viewerA).not.toBeNull();
      expect(viewerA!.scopes).toEqual(["view"]);

      // AC-5: PublicOrderDto excludes staff/internal fields
      const pubRes = await getPublicOrderByViewer(ordA.publicId, viewerA!, {
        db: ctx.appDb,
      });
      expect(isOk(pubRes)).toBe(true);
      if (isOk(pubRes)) {
        const keys = Object.keys(pubRes.value);
        expect(keys).not.toContain("trierSaleNumber");
        expect(keys).not.toContain("customerNote");
        expect(keys).not.toContain("idempotencyKey");
        expect(keys).not.toContain("requestHash");
      }

      // AC-8 & AC-9: viewer cancels in PENDING_CONFIRMATION -> succeeds and revokes all tokens
      const cancelRes = await cancelOrderByViewer(viewerA!, ordA.publicId, {
        db: ctx.appDb,
      });
      expect(isOk(cancelRes)).toBe(true);
      expect(
        isErr(await redeemAccessToken(mintedA.rawToken, { db: ctx.appDb })),
      ).toBe(true);

      // AC-8: viewer CANNOT cancel after confirm (CONFIRMED_PAY_AT_STORE)
      await confirmOrder(attendant, ordB.id, { db: ctx.appDb });
      const cookieB = upsertOrderAccessCookie(
        null,
        {
          p: ordB.publicId,
          s: "v",
          e: Math.floor(now.getTime() / 1_000) + 3600,
        },
        TEST_COOKIE_SECRET,
        now,
      );
      const viewerBConfirmed = await getOrderViewer(ordB.publicId, {
        db: ctx.appDb,
        rawCookie: cookieB,
        cookieSecret: TEST_COOKIE_SECRET,
        customerId: null,
      });
      const deniedCancel = await cancelOrderByViewer(
        viewerBConfirmed!,
        ordB.publicId,
        { db: ctx.appDb },
      );
      expect(isErr(deniedCancel) && deniedCancel.error.code).toBe(
        "InvalidTransition",
      );

      // AC-9: rejectOrder also revokes tokens
      const ordC = await makeOrder(ctx, { unitId, productId, quantity: 1 });
      const tokC = await mintAccessToken(ctx.appDb, ordC.id, {
        scopes: ["view"],
        ttlMs: VIEW_TOKEN_TTL_MS,
        label: "checkout",
      });
      await rejectOrder(
        attendant,
        { orderId: ordC.id, reasonCode: "out_of_stock" },
        { db: ctx.appDb },
      );
      expect(
        isErr(await redeemAccessToken(tokC.rawToken, { db: ctx.appDb })),
      ).toBe(true);
    });

    it("F3a-02 AC-2, AC-10, AC-11, AC-14, AC-15: /acesso headers & rate limit, WhatsApp share link, and rollback atomicity", async () => {
      const admin = makeStaff("admin", []);
      const { unitId, productId } = await seedUnitAndProduct(ctx, admin);
      const unitB = (await makeUnitWithProfile(ctx)).id;
      const attendantA = makeStaff("attendant", [unitId]);
      const attendantB = makeStaff("attendant", [unitB]);

      const ord = await makeOrder(ctx, { unitId, productId, quantity: 1 });

      // AC-14: cross-unit attendant gets NotFound; same-unit gets wa.me link & rate-limited on 2nd call
      const crossWa = await buildWhatsAppShareLink(attendantB, ord.id, "view", {
        db: ctx.appDb,
      });
      expect(isErr(crossWa) && crossWa.error.code).toBe("NotFound");

      const waRes = await buildWhatsAppShareLink(attendantA, ord.id, "view", {
        db: ctx.appDb,
        baseUrl: "https://loja.example.test",
      });
      expect(isOk(waRes)).toBe(true);
      if (isOk(waRes)) {
        expect(waRes.value.url).toMatch(/^https:\/\/wa\.me\/55\d+\?text=/);
        expect(decodeURIComponent(waRes.value.url)).toContain(ord.number);
        expect(decodeURIComponent(waRes.value.url)).toContain("/acesso/");
      }

      const waSecond = await buildWhatsAppShareLink(attendantA, ord.id, "view", {
        db: ctx.appDb,
      });
      expect(isErr(waSecond) && waSecond.error.code).toBe("RateLimited");

      // AC-2 & AC-11: invalid token -> 303 /pedido/indisponivel with security headers
      const badReq = new NextRequest("http://localhost:3000/acesso/bad-token", {
        headers: { "x-sl-client-ip": "203.0.113.10" },
      });
      const badRes = await redeemAccessRoute(badReq, {
        params: Promise.resolve({ token: "bad-token" }),
      });
      expect(badRes.status).toBe(303);
      expect(badRes.headers.get("location")).toContain("/pedido/indisponivel");
      expect(badRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(badRes.headers.get("cache-control")).toBe("no-store");
      expect(badRes.headers.get("x-robots-tag")).toBe("noindex");

      // Valid token -> 303 /pedido/[publicId] without token + sets sl_oa cookie
      const goodTok = await mintAccessToken(ctx.appDb, ord.id, {
        scopes: ["view"],
        ttlMs: VIEW_TOKEN_TTL_MS,
        label: "checkout",
      });
      const goodReq = new NextRequest(
        `http://localhost:3000/acesso/${goodTok.rawToken}`,
        { headers: { "x-sl-client-ip": "203.0.113.11" } },
      );
      const goodRes = await redeemAccessRoute(goodReq, {
        params: Promise.resolve({ token: goodTok.rawToken }),
      });
      expect(goodRes.status).toBe(303);
      expect(goodRes.headers.get("location")).toContain(
        `/pedido/${ord.publicId}`,
      );
      expect(goodRes.headers.get("location")).not.toContain(goodTok.rawToken);
      expect(goodRes.cookies.get(ORDER_ACCESS_COOKIE_NAME)?.value).toBeTruthy();

      // AC-10: 31st request from same rightmost IP -> 429 even when client forges left-most X-Forwarded-For
      for (let i = 0; i < 30; i += 1) {
        const req = new NextRequest("http://localhost:3000/acesso/short", {
          headers: {
            "x-forwarded-for": `198.51.100.${i}, 203.0.113.50`,
          },
        });
        const r = await redeemAccessRoute(req, {
          params: Promise.resolve({ token: "short" }),
        });
        expect(r.status).toBe(303);
      }
      const blocked = await redeemAccessRoute(
        new NextRequest("http://localhost:3000/acesso/short", {
          headers: {
            "x-forwarded-for": "198.51.100.250, 203.0.113.50",
          },
        }),
        { params: Promise.resolve({ token: "short" }) },
      );
      expect(blocked.status).toBe(429);

      // AC-15: transaction rollback leaves zero email jobs
      await ctx.appDb.delete(job);
      await expect(
        ctx.appDb.transaction(async (tx) => {
          await enqueueOrderEmail(tx, {
            template: "order.received",
            orderId: ord.id,
            revision: 99,
          });
          throw new Error("FORCE_ROLLBACK");
        }),
      ).rejects.toThrow("FORCE_ROLLBACK");
      expect(await ctx.appDb.select().from(job)).toHaveLength(0);
    });
  },
);
