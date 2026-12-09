import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireOrderEmailHandler } from "@/app/_composition/jobs";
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
import {
  releaseDeliverySlotBooking,
  replaceDeliveryFeeBands,
  replaceDeliverySlotRules,
} from "@/modules/fulfillment/commands";
import type { QuoteDeliveryDeps } from "@/modules/fulfillment/queries";
import { deliverySlotBooking } from "@/modules/fulfillment/schema";
import {
  createCustomerAddress,
  updateCustomerAddress,
} from "@/modules/identity/commands";
import type { CustomerActor, StaffActor } from "@/modules/identity/dto";
import { applyStock } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import {
  cancelOrder,
  cancelOrderByViewer,
  confirmOrder,
  eraseOrderSubjectData,
  expireOrder,
  placeOrder,
  rejectOrder,
  reopenOrder,
  reviseOrder,
  startPreparing,
} from "@/modules/orders/commands";
import {
  exportOrderSubjectData,
  getPublicOrderByViewer,
} from "@/modules/orders/queries";
import { order } from "@/modules/orders/schema";
import {
  createPixPayment,
  processRefund,
  runReconcilePaymentsJob,
} from "@/modules/payments/commands";
import { FakePaymentProvider } from "@/modules/payments/providers/fake/fake-provider";
import { payment, refund } from "@/modules/payments/schema";
import { createUnitClosure, setSetting } from "@/modules/settings/commands";
import { getSeededUnit, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

// Tuesday 2026-12-08 09:00 America/Sao_Paulo = 12:00Z
const BASE_ISO = "2026-12-08T12:00:00.000Z";
// Slot on Wednesday 2026-12-09 (weekday 3) 14:00-16:00 BRT
const SLOT_DATE = "2026-12-09";
const SLOT_STARTS = "14:00";
const SLOT_ENDS = "16:00";

function makeStaff(role: StaffActor["role"], unitIds: string[]): StaffActor {
  return {
    realm: "staff",
    id: `staff-${role}-${randomUUID().slice(0, 6)}`,
    name: `Staff ${role}`,
    email: `${role}@santaluzia.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

function makeFakeProviders(options?: {
  cepMap?: Record<
    string,
    {
      street: string;
      neighborhood: string;
      city: string;
      state: string;
      ibgeCode: string | null;
      coordinates?: { lat: number; lng: number } | null;
    }
  >;
  distanceM?: number;
  geocodePrecision?: "address" | "cep";
  failRoute?: boolean;
}): QuoteDeliveryDeps["providers"] {
  const defaultCep = {
    street: "Rua das Palmeiras",
    neighborhood: "Centro",
    city: "Tubarão",
    state: "SC",
    ibgeCode: "4218707",
    coordinates: { lat: -28.475, lng: -49.005 },
  };
  return {
    primaryCepProvider: {
      name: "viacep",
      async lookupCep(cep8: string) {
        const entry = options?.cepMap?.[cep8] ?? defaultCep;
        return {
          cep: cep8,
          provider: "viacep" as const,
          ...entry,
          coordinates: entry.coordinates ?? null,
        };
      },
    },
    fallbackCepProvider: {
      name: "brasilapi",
      async lookupCep(cep8: string) {
        const entry = options?.cepMap?.[cep8] ?? defaultCep;
        return {
          cep: cep8,
          provider: "brasilapi" as const,
          ...entry,
          coordinates: entry.coordinates ?? null,
        };
      },
    },
    geocodeProvider: {
      name: "ors",
      async geocode() {
        return {
          lat: -28.475,
          lng: -49.005,
          provider: "ors",
          precision: options?.geocodePrecision ?? "address",
        };
      },
    },
    routeProvider: {
      name: "ors",
      async route() {
        if (options?.failRoute) {
          throw new Error("ORS route failed");
        }
        return {
          distanceM: options?.distanceM ?? 2400,
          durationS: 360,
          provider: "ors",
        };
      },
    },
  };
}

describe.skipIf(!hasDatabase)(
  "F3d-03: Delivery checkout, slot locking, lifecycle, IDOR, LGPD, and fixed shipping (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    let km60Id = "";
    let morrotesId = "";
    let admin: StaffActor;
    let productId = "";

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      const km60 = await getSeededUnit(ctx, "km60");
      const morrotes = await getSeededUnit(ctx, "morrotes");
      km60Id = km60.id;
      morrotesId = morrotes.id;
      admin = makeStaff("admin", [km60Id, morrotesId]);
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    async function seedDeliveryUnit(
      unitId: string,
      capacity = 2,
      overrides?: {
        deliveryEnabled?: boolean;
        withCoords?: boolean;
        pixEnabled?: boolean;
        cardEnabled?: boolean;
      },
    ) {
      const deliveryEnabled = overrides?.deliveryEnabled ?? true;
      const withCoords = overrides?.withCoords ?? true;
      const pixEnabled = overrides?.pixEnabled ?? true;
      const cardEnabled = overrides?.cardEnabled ?? false;

      // Ensure unit coordinates
      await ctx.migratorPool.query(
        `UPDATE "unit_profile" SET "lat" = $2, "lng" = $3 WHERE "unit_id" = $1`,
        [
          unitId,
          withCoords ? "-28.481000" : null,
          withCoords ? "-49.006000" : null,
        ],
      );

      await ctx.migratorPool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
         VALUES
           ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
           ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1),
           ('unit.temporarilyClosed', 'unit', $1, 'false'::jsonb, 1)
         ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = EXCLUDED."value"`,
        [unitId],
      );
      await setSetting(admin, "orders.maxOpenPerCustomer", 20, { db: ctx.appDb });
      await setSetting(admin, "payments.pix.enabled", pixEnabled, { db: ctx.appDb });
      await setSetting(admin, "payments.pix.provider", "fake", { db: ctx.appDb });
      await setSetting(admin, "payments.card.enabled", cardEnabled, { db: ctx.appDb });
      await setSetting(admin, "payments.card.provider", "fake", { db: ctx.appDb });
      await setSetting(admin, "delivery.enabled", deliveryEnabled, { unitId, db: ctx.appDb });
      await setSetting(admin, "delivery.maxDistanceM", 10000, { unitId, db: ctx.appDb });
      await setSetting(admin, "delivery.minFeeCents", 500, { unitId, db: ctx.appDb });
      await setSetting(admin, "delivery.freeAboveCents", 20000, { unitId, db: ctx.appDb });
      await setSetting(admin, "delivery.leadTimeMinutes", 60, { unitId, db: ctx.appDb });
      await setSetting(admin, "delivery.cutoffMinutes", 30, { unitId, db: ctx.appDb });

      const bandsRes = await replaceDeliveryFeeBands(
        admin,
        {
          unitId,
          maxDistanceM: 10000,
          bands: [
            { maxDistanceM: 3000, feeCents: 790, sort: 0 },
            { maxDistanceM: 10000, feeCents: 1490, sort: 1 },
          ],
        },
        { db: ctx.appDb },
      );
      if (!isOk(bandsRes)) throw new Error(bandsRes.error.message);

      // Rules for weekdays 1..6 (Mon..Sat): 08:00-12:00 and 14:00-18:00, 120-min slots
      const rules = [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
        { weekday, starts: "08:00", ends: "12:00", slotMinutes: 120, capacity },
        { weekday, starts: "14:00", ends: "18:00", slotMinutes: 120, capacity },
      ]);
      const rulesRes = await replaceDeliverySlotRules(
        admin,
        { unitId, rules },
        { db: ctx.appDb },
      );
      if (!isOk(rulesRes)) throw new Error(rulesRes.error.message);
    }

    async function seedProduct(unitIds: string[], priceCents = 4500, stock = 50) {
      const cat = await createCategory(
        admin,
        {
          name: `Higiene F3d-03 ${randomUUID().slice(0, 6)}`,
          sellable: true,
          requiresReview: false,
          published: true,
        },
        { db: ctx.appDb },
      );
      if (!isOk(cat)) throw new Error(cat.error.message);

      const prod = await createProduct(
        admin,
        {
          name: "Sabonete Liquido Secreto X99",
          description:
            "Sabonete líquido suave sintético para testes de entrega com mais de trinta caracteres.",
          categoryId: cat.value.id,
          maxPerCart: 10,
        },
        { db: ctx.appDb },
      );
      if (!isOk(prod)) throw new Error(prod.error.message);

      await ctx.appDb.insert(productImage).values({
        productId: prod.value.id,
        storageKey: `test/${prod.value.id}.webp`,
        width: 400,
        height: 400,
        alt: "Produto teste",
        sort: 0,
        isPrimary: true,
      });

      await updateProductPrice(admin, { productId: prod.value.id, priceCents }, { db: ctx.appDb });
      await publishProduct(admin, { productId: prod.value.id }, { db: ctx.appDb });

      for (const uid of unitIds) {
        await applyStock(
          ctx.appDb,
          {
            unitId: uid,
            productId: prod.value.id,
            delta: stock,
            reason: "MANUAL_EDIT",
            actorId: admin.id,
            note: "Seed F3d-03",
          },
        );
      }

      return prod.value.id;
    }

    async function seedCustomer(email: string, name: string): Promise<CustomerActor> {
      const id = `cust-${randomUUID()}`;
      const now = new Date(BASE_ISO);
      await ctx.migratorPool.query(
        `INSERT INTO "customer_user" ("id", "name", "email", "email_verified", "accepted_at", "created_at", "updated_at")
         VALUES ($1, $2, $3, true, $4, $4, $4)`,
        [id, name, email, now],
      );
      return {
        realm: "customer",
        id,
        name,
        email,
        emailVerified: true,
      };
    }

    beforeEach(async () => {
      await resetDatabase(ctx);
      await seedDeliveryUnit(km60Id, 2);
      await seedDeliveryUnit(morrotesId, 2);
      productId = await seedProduct([km60Id, morrotesId], 4500, 50);
    });

    it("AC-1: N+1 concurrent placeOrder calls for capacity N yield exactly N successes and independent locks across units/dates/slots", async () => {
      const clock = createFixedClock(BASE_ISO);
      const providers = makeFakeProviders({ distanceM: 2400 });

      // 3 truly concurrent requests for capacity 2 on the same (km60, SLOT_DATE, 14:00-16:00)
      const attempts = [1, 2, 3].map((i) =>
        placeOrder(
          {
            unitSlug: "km60",
            fulfillmentType: "delivery",
            paymentMode: "online",
            contact: {
              name: `Cliente Concorrente ${i}`,
              email: `conc${i}@example.test`,
              phone: `(48) 99999-000${i}`,
            },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
            delivery: {
              address: { cep: "88701-000", number: String(100 + i) },
              slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
            },
          },
          { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
        ),
      );

      const results = await Promise.all(attempts);
      const successes = results.filter((r) => isOk(r));
      const failures = results.filter((r) => isErr(r));

      expect(successes).toHaveLength(2);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.ok ? "" : failures[0]!.error.code).toBe("SlotUnavailable");

      const activeBookings = await ctx.appDb
        .select()
        .from(deliverySlotBooking)
        .where(
          and(
            eq(deliverySlotBooking.unitId, km60Id),
            eq(deliverySlotBooking.slotDate, SLOT_DATE),
            eq(deliverySlotBooking.starts, SLOT_STARTS),
            eq(deliverySlotBooking.ends, SLOT_ENDS),
            inArray(deliverySlotBooking.status, ["tentative", "confirmed"]),
          ),
        );
      expect(activeBookings).toHaveLength(2);

      // Independent locks: different unit (morrotes), different date (2026-12-10), different slot (16:00-18:00) all succeed!
      const independentResults = await Promise.all([
        placeOrder(
          {
            unitSlug: "morrotes",
            fulfillmentType: "delivery",
            paymentMode: "online",
            contact: { name: "Outro Unit", email: "u@example.test", phone: "(48) 99999-1001" },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
            delivery: {
              address: { cep: "88701-000", number: "201" },
              slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
            },
          },
          { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
        ),
        placeOrder(
          {
            unitSlug: "km60",
            fulfillmentType: "delivery",
            paymentMode: "online",
            contact: { name: "Outra Data", email: "d@example.test", phone: "(48) 99999-1002" },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
            delivery: {
              address: { cep: "88701-000", number: "202" },
              slot: { date: "2026-12-10", starts: SLOT_STARTS, ends: SLOT_ENDS },
            },
          },
          { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
        ),
        placeOrder(
          {
            unitSlug: "km60",
            fulfillmentType: "delivery",
            paymentMode: "online",
            contact: { name: "Outro Horario", email: "h@example.test", phone: "(48) 99999-1003" },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
            delivery: {
              address: { cep: "88701-000", number: "203" },
              slot: { date: SLOT_DATE, starts: "16:00", ends: "18:00" },
            },
          },
          { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
        ),
      ]);

      expect(independentResults.every((r) => isOk(r))).toBe(true);
    });

    it("AC-2: reject, expire, cancel (staff & viewer) release slot booking idempotently; confirm maintains; reopen revalidates", async () => {
      const clock = createFixedClock(BASE_ISO);
      const providers = makeFakeProviders();
      const manager = makeStaff("manager", [km60Id]);
      await seedDeliveryUnit(km60Id, 1); // capacity 1 for crisp testing

      const placeOne = (email: string) =>
        placeOrder(
          {
            unitSlug: "km60",
            fulfillmentType: "delivery",
            paymentMode: "online",
            contact: { name: "Cliente AC2", email, phone: "(48) 99999-2222" },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
            delivery: {
              address: { cep: "88701-000", number: "10" },
              slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
            },
          },
          { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
        );

      // 1. Place -> confirm (tentative -> confirmed) -> cancel by staff (released)
      const o1 = await placeOne("ac2-1@example.test");
      expect(isOk(o1)).toBe(true);
      if (!isOk(o1)) return;

      const conf = await confirmOrder(manager, o1.value.orderId, { db: ctx.appDb, clock });
      expect(isOk(conf)).toBe(true);
      const [b1Confirmed] = await ctx.appDb
        .select()
        .from(deliverySlotBooking)
        .where(eq(deliverySlotBooking.orderId, o1.value.orderId));
      expect(b1Confirmed?.status).toBe("confirmed");

      // Slot still full while confirmed
      const blocked = await placeOne("ac2-blocked@example.test");
      expect(isErr(blocked)).toBe(true);

      const cancelled = await cancelOrder(
        manager,
        { orderId: o1.value.orderId, reasonCode: "customer_request" },
        { db: ctx.appDb, clock },
      );
      expect(isOk(cancelled)).toBe(true);

      // Idempotent double release does not throw or alter count
      const relAgain = await releaseDeliverySlotBooking(ctx.appDb, o1.value.orderId, clock.now());
      expect(relAgain.released).toBe(false);

      // 2. Now slot is free -> place o2 -> rejectOrder -> released
      const o2 = await placeOne("ac2-2@example.test");
      expect(isOk(o2)).toBe(true);
      if (!isOk(o2)) return;

      const rejected = await rejectOrder(
        manager,
        { orderId: o2.value.orderId, reasonCode: "out_of_stock" },
        { db: ctx.appDb, clock },
      );
      expect(isOk(rejected)).toBe(true);

      // 3. Place o3 -> cancelOrderByViewer -> released
      const o3 = await placeOne("ac2-3@example.test");
      expect(isOk(o3)).toBe(true);
      if (!isOk(o3)) return;

      const viewerCancel = await cancelOrderByViewer(
        {
          orderId: o3.value.orderId,
          publicId: o3.value.publicId,
          scopes: ["view"],
          via: "token",
        },
        o3.value.publicId,
        { db: ctx.appDb, clock },
      );
      expect(isOk(viewerCancel)).toBe(true);

      // 4. Place o4 -> expireOrder -> released -> place o5 fills slot -> reopenOrder(o4) REFUSED (SlotUnavailable)
      const o4 = await placeOne("ac2-4@example.test");
      expect(isOk(o4)).toBe(true);
      if (!isOk(o4)) return;

      const expired = await expireOrder(manager, o4.value.orderId, { db: ctx.appDb, clock });
      expect(isOk(expired)).toBe(true);

      const o5 = await placeOne("ac2-5@example.test");
      expect(isOk(o5)).toBe(true);
      if (!isOk(o5)) return;

      const reopenFull = await reopenOrder(manager, o4.value.orderId, { db: ctx.appDb, clock });
      expect(isErr(reopenFull)).toBe(true);
      if (isErr(reopenFull)) {
        expect(reopenFull.error.code).toBe("SlotUnavailable");
      }

      // Cancel o5 -> reopen o4 now succeeds and booking returns to tentative
      await cancelOrder(
        manager,
        { orderId: o5.value.orderId, reasonCode: "other" },
        { db: ctx.appDb, clock },
      );
      const reopenOk = await reopenOrder(manager, o4.value.orderId, { db: ctx.appDb, clock });
      expect(isOk(reopenOk)).toBe(true);
      const [b4] = await ctx.appDb
        .select()
        .from(deliverySlotBooking)
        .where(eq(deliverySlotBooking.orderId, o4.value.orderId));
      expect(b4?.status).toBe("tentative");

      // Consistency check: zero terminal orders keep active bookings
      const activeOnTerminal = await ctx.appDb
        .select({ orderId: deliverySlotBooking.orderId, orderStatus: order.status })
        .from(deliverySlotBooking)
        .innerJoin(order, eq(deliverySlotBooking.orderId, order.id))
        .where(
          and(
            inArray(deliverySlotBooking.status, ["tentative", "confirmed"]),
            inArray(order.status, ["REJECTED", "EXPIRED", "CANCELLED", "REFUNDED"]),
          ),
        );
      expect(activeOnTerminal).toHaveLength(0);
    });

    it("AC-3: total = subtotal + shipping; tampered client shipping/distance/approx are ignored; approx is persisted internally", async () => {
      const clock = createFixedClock(BASE_ISO);
      // Route fails -> approx = true, fee calculated on server from approximated distance
      const providers = makeFakeProviders({ failRoute: true });

      const res = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: "Cliente AC3", email: "ac3@example.test", phone: "(48) 99999-3333" },
          acceptTerms: true,
          items: [{ productId, qty: 2 }], // subtotal = 9000
          idempotencyKey: randomUUID(),
          shippingCents: 0, // tampered!
          feeCents: 1, // tampered!
          distanceM: 5, // tampered!
          approx: false, // tampered!
          delivery: {
            address: {
              cep: "88701-000",
              number: "55",
              complement: "Casa 2",
              reference: "Esquina",
            },
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
      );

      expect(isOk(res)).toBe(true);
      if (!isOk(res)) return;

      const [row] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, res.value.orderId));

      expect(row?.subtotalCents).toBe(9000);
      expect(row?.shippingCents).toBe(790); // first band <= 3000m (NOT 0 or 1!)
      expect(row?.totalCents).toBe(9790);
      expect(row?.deliveryApprox).toBe(true);
      expect(row?.deliveryDistanceM).toBeGreaterThan(0);
    });

    it("AC-4: outside Tubarão, delivery.enabled=false, or unit missing coordinates refuses delivery while pickup still works", async () => {
      const clock = createFixedClock(BASE_ISO);
      const outsideProviders = makeFakeProviders({
        cepMap: {
          "88010000": {
            street: "Rua Felipe Schmidt",
            neighborhood: "Centro",
            city: "Florianópolis",
            state: "SC",
            ibgeCode: "4205407",
          },
        },
      });

      const outsideRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: "Fora Cidade", email: "fora@example.test", phone: "(48) 99999-4441" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            address: { cep: "88010-000", number: "10" },
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: outsideProviders },
      );
      expect(isErr(outsideRes)).toBe(true);
      if (isErr(outsideRes)) {
        expect(outsideRes.error.code).toBe("FulfillmentUnavailable");
        expect(outsideRes.error.message).toContain("Tubarão");
      }

      // Disable delivery on km60 -> delivery fails, pickup succeeds
      await setSetting(admin, "delivery.enabled", false, { unitId: km60Id, db: ctx.appDb });
      const disabledRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: "Desativado", email: "dis@example.test", phone: "(48) 99999-4442" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            address: { cep: "88701-000", number: "10" },
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: makeFakeProviders() },
      );
      expect(isErr(disabledRes)).toBe(true);

      const pickupRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: { name: "Retirada OK", email: "ret@example.test", phone: "(48) 99999-4443" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" } },
      );
      expect(isOk(pickupRes)).toBe(true);

      // Unit without coordinates -> delivery refused
      await seedDeliveryUnit(km60Id, 2, { deliveryEnabled: true, withCoords: false });
      const noCoordRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: "Sem Coord", email: "nc@example.test", phone: "(48) 99999-4444" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            address: { cep: "88701-000", number: "10" },
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: makeFakeProviders() },
      );
      expect(isErr(noCoordRes)).toBe(true);
      if (isErr(noCoordRes)) {
        expect(noCoordRes.error.code).toBe("FulfillmentUnavailable");
      }
    });

    it("AC-5: delivery with pay_at_store or without any enabled online payment provider is refused", async () => {
      const clock = createFixedClock(BASE_ISO);
      const providers = makeFakeProviders();

      const payAtStoreRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "pay_at_store",
          contact: { name: "Pay Store", email: "ps@example.test", phone: "(48) 99999-5551" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            address: { cep: "88701-000", number: "10" },
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
      );
      expect(isErr(payAtStoreRes)).toBe(true);
      if (isErr(payAtStoreRes)) {
        expect(payAtStoreRes.error.code).toBe("PaymentMethodUnavailable");
      }

      // Disable both Pix and Card -> online delivery refused
      await setSetting(admin, "payments.pix.enabled", false, { db: ctx.appDb });
      await setSetting(admin, "payments.card.enabled", false, { db: ctx.appDb });

      const noOnlineRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: "No Online", email: "no@example.test", phone: "(48) 99999-5552" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            address: { cep: "88701-000", number: "10" },
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
      );
      expect(isErr(noOnlineRes)).toBe(true);
      if (isErr(noOnlineRes)) {
        expect(noOnlineRes.error.code).toBe("PaymentMethodUnavailable");
      }

      // Enable card only -> online delivery allowed
      await setSetting(admin, "payments.card.enabled", true, { db: ctx.appDb });
      const cardOnlyRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: "Card Only", email: "co@example.test", phone: "(48) 99999-5553" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            address: { cep: "88701-000", number: "10" },
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
      );
      expect(isOk(cardOnlyRes)).toBe(true);
    });

    it("AC-6 & AC-7: saved address snapshot is immutable after edits; customer A cannot use customer B saved address (IDOR); guest cannot use saved address", async () => {
      const clock = createFixedClock(BASE_ISO);
      const providers = makeFakeProviders();

      const custA = await seedCustomer("cust-a@example.test", "Cliente A");
      const custB = await seedCustomer("cust-b@example.test", "Cliente B");

      const addrA = await createCustomerAddress(
        custA,
        {
          label: "Casa A",
          cep: "88701-000",
          street: "Rua Original A",
          number: "111",
          complement: "Apto 11",
          neighborhood: "Centro",
          city: "Tubarão",
          reference: "Ref Original",
          isDefault: true,
        },
        { db: ctx.appDb },
      );
      const addrB = await createCustomerAddress(
        custB,
        {
          label: "Casa B",
          cep: "88701-000",
          street: "Rua Secreta B",
          number: "222",
          neighborhood: "Oficinas",
          city: "Tubarão",
          isDefault: true,
        },
        { db: ctx.appDb },
      );
      if (!isOk(addrA) || !isOk(addrB)) throw new Error("Failed to seed addresses");

      // AC-6: place order with addrA, then update addrA -> order snapshot stays unchanged
      const placed = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: custA.name, email: custA.email, phone: "(48) 99999-6661" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            savedAddressId: addrA.value.id,
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: custA, fulfillmentProviders: providers },
      );
      expect(isOk(placed)).toBe(true);
      if (!isOk(placed)) return;

      await updateCustomerAddress(
        custA,
        {
          addressId: addrA.value.id,
          label: "Casa A Editada",
          cep: "88702-000",
          street: "Rua Alterada Depois",
          number: "999",
          complement: "Casa Nova",
          neighborhood: "Vila Moema",
          city: "Tubarão",
          reference: "Nova Ref",
          isDefault: true,
        },
        { db: ctx.appDb },
      );

      const [orderRow] = await ctx.appDb
        .select({ deliveryAddress: order.deliveryAddress })
        .from(order)
        .where(eq(order.id, placed.value.orderId));
      const snap = orderRow?.deliveryAddress as Record<string, unknown>;
      expect(snap.number).toBe("111");
      expect(snap.complement).toBe("Apto 11");
      expect(snap.reference).toBe("Ref Original");
      expect(snap.cep).toBe("88701000");

      // AC-7 IDOR: custA using custB's savedAddressId gets identical NotFound as nonexistent UUID
      const idorRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: custA.name, email: custA.email, phone: "(48) 99999-6661" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            savedAddressId: addrB.value.id,
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: custA, fulfillmentProviders: providers },
      );
      const nonExistentRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: custA.name, email: custA.email, phone: "(48) 99999-6661" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            savedAddressId: randomUUID(),
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: custA, fulfillmentProviders: providers },
      );
      expect(isErr(idorRes)).toBe(true);
      expect(isErr(nonExistentRes)).toBe(true);
      if (isErr(idorRes) && isErr(nonExistentRes)) {
        expect(idorRes.error).toEqual(nonExistentRes.error);
        expect(idorRes.error.code).toBe("NotFound");
      }

      // Guest trying to use savedAddressId -> identical NotFound
      const guestRes = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: { name: "Guest", email: "g@example.test", phone: "(48) 99999-6662" },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
          delivery: {
            savedAddressId: addrA.value.id,
            slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
          },
        },
        { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
      );
      expect(isErr(guestRes)).toBe(true);
      if (isErr(guestRes)) {
        expect(guestRes.error.code).toBe("NotFound");
      }
    });

    it("AC-8: past slot, within leadTime, outside hours/closure, and full slot are all refused on the server", async () => {
      // Tuesday 2026-12-08 09:30 BRT = 12:30Z (leadTime = 60 min -> minStart = 10:30 BRT)
      const clock = createFixedClock("2026-12-08T12:30:00.000Z");
      const providers = makeFakeProviders();

      // Close 2026-12-10 all day
      await createUnitClosure(
        admin,
        {
          unitId: km60Id,
          date: "2026-12-10",
          opens: null,
          closes: null,
          reason: "Feriado teste",
        },
        { db: ctx.appDb },
      );

      const trySlot = (date: string, starts: string, ends: string, idx: number) =>
        placeOrder(
          {
            unitSlug: "km60",
            fulfillmentType: "delivery",
            paymentMode: "online",
            contact: { name: `AC8 ${idx}`, email: `ac8-${idx}@example.test`, phone: `(48) 99999-880${idx}` },
            acceptTerms: true,
            items: [{ productId, qty: 1 }],
            idempotencyKey: randomUUID(),
            delivery: {
              address: { cep: "88701-000", number: "10" },
              slot: { date, starts, ends },
            },
          },
          { db: ctx.appDb, clock, actor: { realm: "anon" }, fulfillmentProviders: providers },
        );

      // 1. Past slot (today 08:00-10:00 BRT when now is 09:30 BRT)
      const past = await trySlot("2026-12-08", "08:00", "10:00", 1);
      expect(isErr(past)).toBe(true);
      if (isErr(past)) expect(past.error.code).toBe("SlotUnavailable");

      // 2. Within leadTime (today 10:00-12:00 BRT when minStart is 10:30 BRT)
      const lead = await trySlot("2026-12-08", "10:00", "12:00", 2);
      expect(isErr(lead)).toBe(true);
      if (isErr(lead)) expect(lead.error.code).toBe("SlotUnavailable");

      // 3. Closure day (2026-12-10)
      const closed = await trySlot("2026-12-10", "14:00", "16:00", 3);
      expect(isErr(closed)).toBe(true);
      if (isErr(closed)) expect(closed.error.code).toBe("SlotUnavailable");

      // 4. Outside configured slot rules / hours (22:00-23:00)
      const outsideHours = await trySlot("2026-12-09", "22:00", "23:00", 4);
      expect(isErr(outsideHours)).toBe(true);
      if (isErr(outsideHours)) expect(outsideHours.error.code).toBe("SlotUnavailable");
    });

    it("Extras: idempotency, masked public page & emails (no PII/product/approx), zero PII in audit/events/jobs, LGPD export/erasure, and fixed shipping on revise & refund", async () => {
      const clock = createFixedClock(BASE_ISO);
      const providers = makeFakeProviders({ distanceM: 2400 });
      const manager = makeStaff("manager", [km60Id]);
      const queue = createJobQueue({ db: ctx.appDb, clock });
      const transport = new MemoryTransport();
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: { transport, from: "no-reply@santaluzia.test" },
      });

      const cust = await seedCustomer("lgpd-del@example.test", "Titular Entrega");
      const idempKey = randomUUID();
      const basePayload = {
        unitSlug: "km60" as const,
        fulfillmentType: "delivery" as const,
        paymentMode: "online" as const,
        contact: { name: cust.name, email: cust.email, phone: "(48) 99999-7777" },
        acceptTerms: true as const,
        items: [{ productId, qty: 2 }], // subtotal 9000 + shipping 790 = 9790
        idempotencyKey: idempKey,
        delivery: {
          address: {
            cep: "88701-000",
            number: "777",
            complement: "Apto 99B",
            reference: "Perto do mercado secreto",
          },
          slot: { date: SLOT_DATE, starts: SLOT_STARTS, ends: SLOT_ENDS },
        },
      };

      const first = await placeOrder(basePayload, {
        db: ctx.appDb,
        clock,
        actor: cust,
        jobQueue: queue,
        fulfillmentProviders: providers,
      });
      expect(isOk(first)).toBe(true);
      if (!isOk(first)) return;

      // Idempotency replay returns same order without second booking
      const replay = await placeOrder(basePayload, {
        db: ctx.appDb,
        clock,
        actor: cust,
        jobQueue: queue,
        fulfillmentProviders: providers,
      });
      expect(isOk(replay)).toBe(true);
      if (isOk(replay)) {
        expect(replay.value.orderId).toBe(first.value.orderId);
      }

      // Same key with different slot -> IdempotencyConflict
      const conflict = await placeOrder(
        {
          ...basePayload,
          delivery: {
            ...basePayload.delivery,
            slot: { date: SLOT_DATE, starts: "16:00", ends: "18:00" },
          },
        },
        {
          db: ctx.appDb,
          clock,
          actor: cust,
          jobQueue: queue,
          fulfillmentProviders: providers,
        },
      );
      expect(isErr(conflict)).toBe(true);
      if (isErr(conflict)) {
        expect(conflict.error.code).toBe("IdempotencyConflict");
      }

      // Public order page DTO: masked address, slot, shipping; NO raw number/complement/CEP/reference/approx
      const pubRes = await getPublicOrderByViewer(
        first.value.publicId,
        {
          orderId: first.value.orderId,
          publicId: first.value.publicId,
          scopes: ["view"],
          via: "token",
        },
        { db: ctx.appDb },
      );
      expect(isOk(pubRes)).toBe(true);
      if (isOk(pubRes)) {
        expect(pubRes.value.fulfillmentType).toBe("delivery");
        expect(pubRes.value.shippingCents).toBe(790);
        expect(pubRes.value.deliveryAddressMasked).toBe(
          "Rua das Palmeiras — Centro, Tubarão/SC",
        );
        expect(pubRes.value.deliverySlotStart).not.toBeNull();
        const pubJson = JSON.stringify(pubRes.value);
        expect(pubJson).not.toContain("777");
        expect(pubJson).not.toContain("Apto 99B");
        expect(pubJson).not.toContain("88701");
        expect(pubJson).not.toContain("mercado secreto");
        expect(pubJson).not.toContain("deliveryApprox");
      }

      // Drain email jobs -> check masked address, slot, shipping, NO number/complement/CEP/reference/product name
      await queue.runOnce();
      await queue.runOnce();
      const receivedEmail = transport.sent.find((m) =>
        m.subject.includes("recebido"),
      );
      expect(receivedEmail).toBeDefined();
      expect(receivedEmail?.text).toContain("Entrega em domicílio");
      expect(receivedEmail?.text).toContain("Rua das Palmeiras — Centro, Tubarão/SC");
      expect(receivedEmail?.text).toContain("09/12/2026, 14:00–16:00");
      expect(receivedEmail?.text).not.toContain("777");
      expect(receivedEmail?.text).not.toContain("Apto 99B");
      expect(receivedEmail?.text).not.toContain("88701");
      expect(receivedEmail?.text).not.toContain("mercado secreto");
      expect(receivedEmail?.text).not.toContain("Sabonete Liquido Secreto X99");

      // Audit, domain_event, and job tables contain ZERO address PII
      const [audits, events, jobs] = await Promise.all([
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
      ]);
      const dbBlob = JSON.stringify({ audits, events, jobs });
      expect(dbBlob).not.toContain("Rua das Palmeiras");
      expect(dbBlob).not.toContain("Apto 99B");
      expect(dbBlob).not.toContain("88701000");
      expect(dbBlob).not.toContain("mercado secreto");

      // Fixed shipping (Decision k): confirm -> pay Pix (total = 9790) -> revise (qty 2->1) keeps shipping 790 -> cancel refunds remaining
      const conf = await confirmOrder(manager, first.value.orderId, {
        db: ctx.appDb,
        clock,
        jobQueue: queue,
      });
      expect(isOk(conf)).toBe(true);

      const fakePayProvider = new FakePaymentProvider();
      const pixRes = await createPixPayment(
        cust,
        { orderId: first.value.orderId },
        { db: ctx.appDb, clock, providers: { fake: fakePayProvider } },
      );
      expect(isOk(pixRes)).toBe(true);
      if (!isOk(pixRes)) return;
      expect(pixRes.value.amountCents).toBe(9790); // subtotal 9000 + shipping 790

      // Mark PAID via fake provider + reconcile job (confirms via getPayment)
      fakePayProvider.simulatePaid(pixRes.value.providerRef);
      const clockAfter3Min = createFixedClock("2026-12-08T12:03:00.000Z");
      const rec = await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock: clockAfter3Min,
        providers: { fake: fakePayProvider },
        jobQueue: queue,
      });
      expect(rec.paidCount).toBe(1);

      await startPreparing(manager, first.value.orderId, { db: ctx.appDb, clock });

      // Revise qty 2 -> 1: shipping stays 790 (fixed!), new total = 4500 + 790 = 5290, partial refund requested = 4500
      const [itemRow] = await ctx.migratorPool
        .query<{ id: string }>(`SELECT id FROM "order_item" WHERE "order_id" = $1`, [
          first.value.orderId,
        ])
        .then((r) => r.rows);

      const revised = await reviseOrder(
        manager,
        {
          orderId: first.value.orderId,
          expectedRevision: 0,
          reasonCode: "out_of_stock",
          adjustments: [{ itemId: itemRow!.id, newQuantity: 1 }],
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(revised)).toBe(true);
      if (isOk(revised)) {
        expect(revised.value.subtotalCents).toBe(4500);
        expect(revised.value.shippingCents).toBe(790);
        expect(revised.value.totalCents).toBe(5290);
      }

      // Cancel paid order -> automatic refund for remaining balance (5290, which includes the 790 shipping!)
      const cancelled = await cancelOrder(
        manager,
        { orderId: first.value.orderId, reasonCode: "customer_request" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(cancelled)).toBe(true);

      const refundRows = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.orderId, first.value.orderId));
      const totalRequestedRefund = refundRows.reduce((s, r) => s + r.amountCents, 0);
      expect(totalRequestedRefund).toBe(9790); // 4500 (revise) + 5290 (cancel including 790 shipping) == exact total paid!

      for (const r of refundRows) {
        await processRefund(r.id, {
          db: ctx.appDb,
          clock,
          providers: { fake: fakePayProvider },
          jobQueue: queue,
        });
      }
      const [payRow] = await ctx.appDb
        .select()
        .from(payment)
        .where(eq(payment.orderId, first.value.orderId));
      expect(payRow?.status).toBe("REFUNDED");

      // LGPD export includes deliveryAddress snapshot; erasure clears deliveryAddress + contact PII
      const exported = await exportOrderSubjectData(ctx.appDb, {
        customerId: cust.id,
      });
      expect(exported).toHaveLength(1);
      expect((exported[0]?.deliveryAddress as Record<string, unknown>)?.cep).toBe(
        "88701000",
      );

      const erased = await eraseOrderSubjectData(
        ctx.appDb,
        { customerId: cust.id },
        clock.now(),
      );
      expect(erased.anonymizedCount).toBe(1);

      const [afterErase] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, first.value.orderId));
      expect(afterErase?.deliveryAddress).toBeNull();
      expect(afterErase?.contactPhone).toBe("");
      expect(afterErase?.totalCents).toBe(5290); // financial record preserved
    });
  },
);
