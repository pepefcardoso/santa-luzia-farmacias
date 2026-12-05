import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  wireOrderEmailHandler,
  wireOrderPushHandler,
} from "@/app/_composition/jobs";
import { auditLog } from "@/lib/db/schema";
import { isErr, isOk } from "@/lib/result";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { staffUnit, staffUser } from "@/modules/identity/schema";
import { applyStock } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import {
  subscribePush,
  unsubscribePush,
  type PushTransport,
} from "@/modules/notifications/commands";
import { ORDER_PUSH_JOB_NAME } from "@/modules/notifications/dto";
import { getStaffPushStatus } from "@/modules/notifications/queries";
import { pushSubscription } from "@/modules/notifications/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import { createOrder } from "@/modules/orders/commands";
import { getSeededUnit, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeFixedClock(iso: string) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    advanceMs(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

function makeSyntheticVapidEnv() {
  return {
    VAPID_PUBLIC_KEY: randomBytes(65).toString("base64url"),
    VAPID_PRIVATE_KEY: randomBytes(32).toString("base64url"),
    VAPID_SUBJECT: "mailto:contato@exemplo.test",
  };
}

function makeSyntheticSubscription(tag: string) {
  return {
    endpoint: `https://push.example.test/v2/${tag}-${randomUUID().slice(0, 8)}`,
    keys: {
      p256dh: randomBytes(65).toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
}

async function seedStaffUser(
  ctx: IntegrationDbContext,
  opts: {
    role: "attendant" | "pharmacist" | "manager" | "admin";
    unitIds: string[];
    active?: boolean;
  },
): Promise<StaffActor> {
  const id = `staff-${opts.role}-${randomUUID().slice(0, 8)}`;
  const email = `${id}@example.test`;
  const name = `Staff ${opts.role} ${id.slice(-4)}`;
  await ctx.appDb.insert(staffUser).values({
    id,
    name,
    email,
    emailVerified: true,
    role: opts.role,
    active: opts.active ?? true,
    twoFactorEnabled: true,
  });
  for (const unitId of opts.unitIds) {
    await ctx.appDb.insert(staffUnit).values({ staffId: id, unitId });
  }
  return {
    realm: "staff",
    id,
    name,
    email,
    role: opts.role,
    unitIds: opts.unitIds,
    isAdmin: opts.role === "admin",
  };
}

async function enableStoreAndCheckout(
  ctx: IntegrationDbContext,
  unitIds: string[],
) {
  await ctx.migratorPool.query(
    `DELETE FROM "app_setting" WHERE "key" IN ('store.enabled', 'checkout.enabled')`,
  );
  await ctx.migratorPool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version", "updated_by")
     VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1, 'test-seed')`,
  );
  for (const unitId of unitIds) {
    await ctx.migratorPool.query(
      `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version", "updated_by")
       VALUES ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1, 'test-seed')`,
      [unitId],
    );
  }
}

async function seedProductWithStock(
  ctx: IntegrationDbContext,
  adminActor: StaffActor,
  unitIds: string[],
  productName = "Protetor Solar FPS 60 Sem Perfume 120ml",
) {
  await enableStoreAndCheckout(ctx, unitIds);
  const suffix = randomUUID().slice(0, 8);
  const catRes = await createCategory(
    adminActor,
    {
      name: `Dermocosméticos ${suffix}`,
      sellable: true,
      requiresReview: false,
      published: true,
      sort: 1,
    },
    { db: ctx.appDb },
  );
  if (!isOk(catRes)) throw new Error(catRes.error.message);

  const prodRes = await createProduct(
    adminActor,
    {
      name: productName,
      description:
        "Protetor solar dermatológico para pele sensível com toque seco e proteção ampla.",
      categoryId: catRes.value.id,
      maxPerCart: 10,
    },
    { db: ctx.appDb },
  );
  if (!isOk(prodRes)) throw new Error(prodRes.error.message);

  const priceRes = await updateProductPrice(
    adminActor,
    { productId: prodRes.value.id, priceCents: 8990 },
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
    alt: "Produto sintético",
    sort: 0,
    isPrimary: true,
  });

  const pubRes = await publishProduct(
    adminActor,
    { productId: prodRes.value.id },
    { db: ctx.appDb },
  );
  if (!isOk(pubRes)) throw new Error(pubRes.error.message);

  for (const unitId of unitIds) {
    const stockRes = await applyStock(ctx.appDb, {
      unitId,
      productId: prodRes.value.id,
      delta: 20,
      reason: "MANUAL_EDIT",
      actorId: adminActor.id,
      note: "Seed push test",
    });
    if (!isOk(stockRes)) throw new Error(stockRes.error.message);
  }

  return prodRes.value;
}

describe.skipIf(!hasDatabase)(
  "F3a-08 Optional Staff Web Push Alerts (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    }, 30_000);

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    afterAll(async () => {
      await ctx?.cleanup();
    });

    it("F3a-08 AC-1: attendant of unit A does not receive push for unit B order; unit B attendant and active admin do; inactive staff does not", async () => {
      const clock = makeFixedClock("2026-12-04T14:00:00Z");
      const vapidEnv = makeSyntheticVapidEnv();

      const unitA = await getSeededUnit(ctx, "km60");
      const unitB = await getSeededUnit(ctx, "morrotes");

      const admin = await seedStaffUser(ctx, { role: "admin", unitIds: [] });
      const attendantA = await seedStaffUser(ctx, {
        role: "attendant",
        unitIds: [unitA.id],
      });
      const attendantB = await seedStaffUser(ctx, {
        role: "attendant",
        unitIds: [unitB.id],
      });
      const inactiveB = await seedStaffUser(ctx, {
        role: "attendant",
        unitIds: [unitB.id],
        active: false,
      });

      const subA = makeSyntheticSubscription("attendant-a");
      const subB = makeSyntheticSubscription("attendant-b");
      const subAdmin = makeSyntheticSubscription("admin");
      const subInactiveB = makeSyntheticSubscription("inactive-b");

      expect(
        isOk(
          await subscribePush(attendantA, subA, {
            db: ctx.appDb,
            clock,
            env: vapidEnv,
          }),
        ),
      ).toBe(true);
      expect(
        isOk(
          await subscribePush(attendantB, subB, {
            db: ctx.appDb,
            clock,
            env: vapidEnv,
          }),
        ),
      ).toBe(true);
      expect(
        isOk(
          await subscribePush(admin, subAdmin, {
            db: ctx.appDb,
            clock,
            env: vapidEnv,
          }),
        ),
      ).toBe(true);
      expect(
        isOk(
          await subscribePush(inactiveB, subInactiveB, {
            db: ctx.appDb,
            clock,
            env: vapidEnv,
          }),
        ),
      ).toBe(true);

      const product = await seedProductWithStock(ctx, admin, [
        unitA.id,
        unitB.id,
      ]);

      const delivered: Array<{ endpoint: string; payload: string }> = [];
      const mockTransport: PushTransport = {
        async send(subscription, payloadJson) {
          delivered.push({
            endpoint: subscription.endpoint,
            payload: payloadJson,
          });
        },
      };

      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: { transport: new MemoryTransport() },
      });
      wireOrderPushHandler(queue, {
        db: ctx.appDb,
        clock,
        transport: mockTransport,
        env: vapidEnv,
      });

      const orderRes = await createOrder(
        { realm: "anon" },
        {
          unitId: unitB.id,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Maria Oliveira Sintética",
            email: "maria.sintetica@example.test",
            phone: "48999990001",
          },
          items: [{ productId: product.id, quantity: 1 }],
          idempotencyKey: `push-ac1-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(orderRes)).toBe(true);

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 10 });

      const deliveredEndpoints = delivered.map((d) => d.endpoint).sort();
      expect(deliveredEndpoints).toEqual([subAdmin.endpoint, subB.endpoint].sort());
      expect(deliveredEndpoints).not.toContain(subA.endpoint);
      expect(deliveredEndpoints).not.toContain(subInactiveB.endpoint);
    });

    it("F3a-08 AC-2: push payload, job payload, and audit_log contain zero PII, values, items, or subscription secrets", async () => {
      const clock = makeFixedClock("2026-12-04T15:00:00Z");
      const vapidEnv = makeSyntheticVapidEnv();

      const unitA = await getSeededUnit(ctx, "km60");
      const admin = await seedStaffUser(ctx, { role: "admin", unitIds: [] });
      const attendant = await seedStaffUser(ctx, {
        role: "attendant",
        unitIds: [unitA.id],
      });

      const sub = makeSyntheticSubscription("pii-check");
      expect(
        isOk(
          await subscribePush(attendant, sub, {
            db: ctx.appDb,
            clock,
            env: vapidEnv,
          }),
        ),
      ).toBe(true);

      const secretProductName = "Fralda Sensível Ultrasseca Sintética 99un";
      const product = await seedProductWithStock(
        ctx,
        admin,
        [unitA.id],
        secretProductName,
      );

      const deliveredPayloads: string[] = [];
      const mockTransport: PushTransport = {
        async send(_subscription, payloadJson) {
          deliveredPayloads.push(payloadJson);
        },
      };

      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: { transport: new MemoryTransport() },
      });
      wireOrderPushHandler(queue, {
        db: ctx.appDb,
        clock,
        transport: mockTransport,
        env: vapidEnv,
      });

      const syntheticName = "Joao Carlos Sintetico";
      const syntheticEmail = "joao.carlos.sintetico@example.test";
      const syntheticPhone = "48988776655";

      const orderRes = await createOrder(
        { realm: "anon" },
        {
          unitId: unitA.id,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: syntheticName,
            email: syntheticEmail,
            phone: syntheticPhone,
          },
          items: [{ productId: product.id, quantity: 2 }],
          idempotencyKey: `push-ac2-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      if (!isOk(orderRes)) throw new Error(orderRes.error.message);

      // Verify job payload in Postgres has ONLY orderId + unitId (zero PII / endpoint / keys)
      const pushJobs = await ctx.appDb
        .select()
        .from(job)
        .where(eq(job.name, ORDER_PUSH_JOB_NAME));
      expect(pushJobs).toHaveLength(1);
      expect(Object.keys(pushJobs[0]!.data as Record<string, unknown>).sort()).toEqual([
        "orderId",
        "unitId",
      ]);
      const rawJobJson = JSON.stringify(pushJobs[0]!.data);
      for (const forbidden of [
        syntheticName,
        syntheticEmail,
        syntheticPhone,
        secretProductName,
        sub.endpoint,
        sub.keys.p256dh,
        sub.keys.auth,
      ]) {
        expect(rawJobJson).not.toContain(forbidden);
      }

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 10 });

      expect(deliveredPayloads).toHaveLength(1);
      const parsed = JSON.parse(deliveredPayloads[0]!) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual(["body", "title", "url"]);
      expect(parsed).toEqual({
        title: `Novo pedido ${orderRes.value.number}`,
        body: unitA.name,
        url: "/admin/pedidos",
      });

      const rawPush = deliveredPayloads[0]!;
      for (const forbidden of [
        syntheticName,
        syntheticEmail,
        syntheticPhone,
        secretProductName,
        "179,80",
        "17980",
        "89,90",
        "R$",
      ]) {
        expect(rawPush).not.toContain(forbidden);
      }

      // Verify audit_log entries never store endpoint, p256dh, or auth
      const auditRows = await ctx.appDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "notifications.push_subscribed"));
      expect(auditRows.length).toBeGreaterThanOrEqual(1);
      const rawAudit = JSON.stringify(auditRows);
      expect(rawAudit).not.toContain(sub.endpoint);
      expect(rawAudit).not.toContain(sub.keys.p256dh);
      expect(rawAudit).not.toContain(sub.keys.auth);
    });

    it("F3a-08 AC-3: HTTP 410 removes expired subscription without failing the job; healthy subscriptions still receive push", async () => {
      const clock = makeFixedClock("2026-12-04T16:00:00Z");
      const vapidEnv = makeSyntheticVapidEnv();

      const unitA = await getSeededUnit(ctx, "km60");
      const admin = await seedStaffUser(ctx, { role: "admin", unitIds: [] });
      const attendant = await seedStaffUser(ctx, {
        role: "attendant",
        unitIds: [unitA.id],
      });

      const subExpired410 = makeSyntheticSubscription("expired-410");
      const subHealthy = makeSyntheticSubscription("healthy");

      expect(
        isOk(
          await subscribePush(attendant, subExpired410, {
            db: ctx.appDb,
            clock,
            env: vapidEnv,
          }),
        ),
      ).toBe(true);
      clock.advanceMs(1_000);
      expect(
        isOk(
          await subscribePush(attendant, subHealthy, {
            db: ctx.appDb,
            clock,
            env: vapidEnv,
          }),
        ),
      ).toBe(true);

      const product = await seedProductWithStock(ctx, admin, [unitA.id]);

      const sentEndpoints: string[] = [];
      const mockTransport: PushTransport = {
        async send(subscription) {
          if (subscription.endpoint === subExpired410.endpoint) {
            const error = Object.assign(new Error("Gone"), { statusCode: 410 });
            throw error;
          }
          sentEndpoints.push(subscription.endpoint);
        },
      };

      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: { transport: new MemoryTransport() },
      });
      wireOrderPushHandler(queue, {
        db: ctx.appDb,
        clock,
        transport: mockTransport,
        env: vapidEnv,
      });

      const orderRes = await createOrder(
        { realm: "anon" },
        {
          unitId: unitA.id,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Ana Paula Sintética",
            email: "ana.sintetica@example.test",
            phone: "48999990002",
          },
          items: [{ productId: product.id, quantity: 1 }],
          idempotencyKey: `push-ac3-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(orderRes)).toBe(true);

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 10 });

      // Healthy subscription still received the push
      expect(sentEndpoints).toEqual([subHealthy.endpoint]);

      // Expired (410) subscription was removed; healthy one remains
      const remaining = await ctx.appDb
        .select()
        .from(pushSubscription)
        .where(eq(pushSubscription.staffId, attendant.id));
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.endpoint).toBe(subHealthy.endpoint);

      // Push job completed with status 'done'
      const pushJobs = await ctx.appDb
        .select()
        .from(job)
        .where(eq(job.name, ORDER_PUSH_JOB_NAME));
      expect(pushJobs[0]?.status).toBe("done");
    });

    it("F3a-08 AC-4: without VAPID configured, status is hidden (configured=false), subscribe returns NotConfigured, and push job is a no-op without error", async () => {
      const clock = makeFixedClock("2026-12-04T17:00:00Z");
      const emptyEnv: Record<string, string | undefined> = {};

      const unitA = await getSeededUnit(ctx, "km60");
      const admin = await seedStaffUser(ctx, { role: "admin", unitIds: [] });

      const status = await getStaffPushStatus(admin, {
        db: ctx.appDb,
        env: emptyEnv,
      });
      expect(status.configured).toBe(false);
      expect(status.vapidPublicKey).toBeNull();

      const subRes = await subscribePush(
        admin,
        makeSyntheticSubscription("no-vapid"),
        { db: ctx.appDb, clock, env: emptyEnv },
      );
      expect(isErr(subRes)).toBe(true);
      if (isErr(subRes)) {
        expect(subRes.error.code).toBe("NotConfigured");
      }

      const product = await seedProductWithStock(ctx, admin, [unitA.id]);
      let transportCalls = 0;
      const mockTransport: PushTransport = {
        async send() {
          transportCalls += 1;
        },
      };

      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: { transport: new MemoryTransport() },
      });
      wireOrderPushHandler(queue, {
        db: ctx.appDb,
        clock,
        transport: mockTransport,
        env: emptyEnv,
      });

      const orderRes = await createOrder(
        { realm: "anon" },
        {
          unitId: unitA.id,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Carlos Sintético",
            email: "carlos.sintetico@example.test",
            phone: "48999990003",
          },
          items: [{ productId: product.id, quantity: 1 }],
          idempotencyKey: `push-ac4-${randomUUID()}`,
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(orderRes)).toBe(true);

      await queue.runOnce({ db: ctx.appDb, clock, maxJobs: 10 });

      expect(transportCalls).toBe(0);
      const pushJobs = await ctx.appDb
        .select()
        .from(job)
        .where(eq(job.name, ORDER_PUSH_JOB_NAME));
      expect(pushJobs).toHaveLength(1);
      expect(pushJobs[0]?.status).toBe("done");
    });

    it("F3a-08 AC-5: unsubscribePush removes the user's subscription; upsert by endpoint and max-5 eviction work", async () => {
      const clock = makeFixedClock("2026-12-04T18:00:00Z");
      const vapidEnv = makeSyntheticVapidEnv();

      const unitA = await getSeededUnit(ctx, "km60");
      const attendant = await seedStaffUser(ctx, {
        role: "attendant",
        unitIds: [unitA.id],
      });

      // Register 6 distinct subscriptions -> oldest (#1) is evicted, leaving 5
      const subs = Array.from({ length: 6 }, (_, i) =>
        makeSyntheticSubscription(`dev-${i + 1}`),
      );
      for (const s of subs) {
        const res = await subscribePush(attendant, s, {
          db: ctx.appDb,
          clock,
          env: vapidEnv,
        });
        expect(isOk(res)).toBe(true);
        clock.advanceMs(1_000);
      }

      const afterSix = await ctx.appDb
        .select()
        .from(pushSubscription)
        .where(eq(pushSubscription.staffId, attendant.id));
      expect(afterSix).toHaveLength(5);
      expect(afterSix.map((r) => r.endpoint)).not.toContain(subs[0]!.endpoint);
      expect(afterSix.map((r) => r.endpoint)).toContain(subs[5]!.endpoint);

      // Upsert existing endpoint (#6) updates keys without increasing count
      const updatedP256dh = randomBytes(65).toString("base64url");
      const upsertRes = await subscribePush(
        attendant,
        {
          endpoint: subs[5]!.endpoint,
          keys: { p256dh: updatedP256dh, auth: subs[5]!.keys.auth },
        },
        { db: ctx.appDb, clock, env: vapidEnv },
      );
      expect(isOk(upsertRes)).toBe(true);
      if (isOk(upsertRes)) {
        expect(upsertRes.value.activeSubscriptionsCount).toBe(5);
      }

      // AC-5: unsubscribe specific endpoint removes only that subscription
      const unsubOne = await unsubscribePush(
        attendant,
        { endpoint: subs[5]!.endpoint },
        { db: ctx.appDb, clock },
      );
      expect(isOk(unsubOne)).toBe(true);
      if (isOk(unsubOne)) {
        expect(unsubOne.value.removedCount).toBe(1);
        expect(unsubOne.value.activeSubscriptionsCount).toBe(4);
      }

      // AC-5: unsubscribe without endpoint removes all remaining subscriptions for the staff user
      const unsubAll = await unsubscribePush(
        attendant,
        {},
        { db: ctx.appDb, clock },
      );
      expect(isOk(unsubAll)).toBe(true);
      if (isOk(unsubAll)) {
        expect(unsubAll.value.removedCount).toBe(4);
        expect(unsubAll.value.activeSubscriptionsCount).toBe(0);
      }

      const statusAfter = await getStaffPushStatus(attendant, {
        db: ctx.appDb,
        env: vapidEnv,
      });
      expect(statusAfter.activeSubscriptionsCount).toBe(0);
    });
  },
);
