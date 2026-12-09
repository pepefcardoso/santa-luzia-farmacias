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
  replaceDeliveryFeeBands,
  replaceDeliverySlotRules,
} from "@/modules/fulfillment/commands";
import {
  getAvailableDeliverySlotsForStaff,
  getDeliverySlotSchedule,
  type QuoteDeliveryDeps,
} from "@/modules/fulfillment/queries";
import { deliverySlotBooking } from "@/modules/fulfillment/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { applyStock } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { MemoryTransport } from "@/modules/notifications/transport";
import {
  cancelOrder,
  completeOrder,
  confirmOrder,
  markOutForDelivery,
  placeOrder,
  recordDeliveryAttemptFailed,
  rejectOrder,
  rescheduleDelivery,
  startPreparing,
} from "@/modules/orders/commands";
import {
  getPublicOrderByViewer,
  getStaffDeliverySheet,
  getStaffOrderDetail,
  listStaffDeliveryOrders,
} from "@/modules/orders/queries";
import { order } from "@/modules/orders/schema";
import {
  createPixPayment,
  processRefund,
  runReconcilePaymentsJob,
} from "@/modules/payments/commands";
import { FakePaymentProvider } from "@/modules/payments/providers/fake/fake-provider";
import { refund } from "@/modules/payments/schema";
import { setSetting } from "@/modules/settings/commands";
import { getSeededUnit, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

// Tuesday 2026-12-08 09:00 America/Sao_Paulo = 12:00Z
const BASE_ISO = "2026-12-08T12:00:00.000Z";
// Slots on Wednesday 2026-12-09 (weekday 3): 14:00-16:00 and 16:00-18:00 BRT
const SLOT_DATE = "2026-12-09";
const SLOT_A = { date: SLOT_DATE, starts: "14:00", ends: "16:00" };
const SLOT_B = { date: SLOT_DATE, starts: "16:00", ends: "18:00" };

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

function makeFakeProviders(approx = false): QuoteDeliveryDeps["providers"] {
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
        return { cep: cep8, provider: "viacep" as const, ...defaultCep };
      },
    },
    fallbackCepProvider: {
      name: "brasilapi",
      async lookupCep(cep8: string) {
        return { cep: cep8, provider: "brasilapi" as const, ...defaultCep };
      },
    },
    geocodeProvider: {
      name: "ors",
      async geocode() {
        return {
          lat: -28.475,
          lng: -49.005,
          provider: "ors",
          precision: approx ? "cep" : "address",
        };
      },
    },
    routeProvider: {
      name: "ors",
      async route() {
        return { distanceM: 2500, durationS: 420, provider: "ors" };
      },
    },
  };
}

async function drainQueue(queue: ReturnType<typeof createJobQueue>, max = 10) {
  for (let i = 0; i < max; i += 1) {
    const ran = await queue.runOnce();
    if (!ran) break;
  }
}

describe.skipIf(!hasDatabase)(
  "F3d-04: Delivery operations in admin panel (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    let km60Id: string;
    let morrotesId: string;
    let admin: StaffActor;
    let attendantKm60: StaffActor;
    let attendantMorrotes: StaffActor;
    let managerKm60: StaffActor;
    let productId: string;
    let productName: string;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      const km60 = await getSeededUnit(ctx, "km60");
      const morrotes = await getSeededUnit(ctx, "morrotes");
      km60Id = km60.id;
      morrotesId = morrotes.id;
      admin = makeStaff("admin", [km60Id, morrotesId]);
      attendantKm60 = makeStaff("attendant", [km60Id]);
      attendantMorrotes = makeStaff("attendant", [morrotesId]);
      managerKm60 = makeStaff("manager", [km60Id]);
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);

      await ctx.migratorPool.query(
        `UPDATE "unit_profile" SET "lat" = '-28.481000', "lng" = '-49.006000' WHERE "unit_id" IN ($1, $2)`,
        [km60Id, morrotesId],
      );

      await ctx.migratorPool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
         VALUES
           ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1),
           ('checkout.enabled', 'unit', $1, 'true'::jsonb, 1),
           ('unit.temporarilyClosed', 'unit', $1, 'false'::jsonb, 1),
           ('checkout.enabled', 'unit', $2, 'true'::jsonb, 1),
           ('unit.temporarilyClosed', 'unit', $2, 'false'::jsonb, 1)
         ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = EXCLUDED."value"`,
        [km60Id, morrotesId],
      );
      await setSetting(admin, "orders.maxOpenPerCustomer", 20, {
        db: ctx.appDb,
      });
      await setSetting(admin, "payments.pix.enabled", true, { db: ctx.appDb });
      await setSetting(admin, "payments.pix.provider", "fake", {
        db: ctx.appDb,
      });

      for (const uid of [km60Id, morrotesId]) {
        await setSetting(admin, "delivery.enabled", true, {
          unitId: uid,
          db: ctx.appDb,
        });
        await setSetting(admin, "delivery.maxDistanceM", 10000, {
          unitId: uid,
          db: ctx.appDb,
        });
        await setSetting(admin, "delivery.minFeeCents", 500, {
          unitId: uid,
          db: ctx.appDb,
        });
        await setSetting(admin, "delivery.freeAboveCents", 50000, {
          unitId: uid,
          db: ctx.appDb,
        });
        await setSetting(admin, "delivery.leadTimeMinutes", 60, {
          unitId: uid,
          db: ctx.appDb,
        });
        await setSetting(admin, "delivery.cutoffMinutes", 60, {
          unitId: uid,
          db: ctx.appDb,
        });
        await replaceDeliveryFeeBands(
          admin,
          {
            unitId: uid,
            maxDistanceM: 10000,
            bands: [
              { maxDistanceM: 5000, feeCents: 800, sort: 0 },
              { maxDistanceM: 10000, feeCents: 1500, sort: 1 },
            ],
          },
          { db: ctx.appDb },
        );
        await replaceDeliverySlotRules(
          admin,
          {
            unitId: uid,
            rules: [
              {
                weekday: 3, // Wednesday 2026-12-09
                starts: "14:00",
                ends: "18:00",
                slotMinutes: 120,
                capacity: 2,
              },
            ],
          },
          { db: ctx.appDb },
        );
      }

      const catRes = await createCategory(
        admin,
        {
          name: "Dermocosméticos F3d04",
          sellable: true,
          requiresReview: false,
          published: true,
        },
        { db: ctx.appDb },
      );
      if (!isOk(catRes)) {
        throw new Error(`Failed to seed category: ${catRes.error.message}`);
      }

      productName = "Protetor Solar FPS 60 SegredoProduto";
      const prodRes = await createProduct(
        admin,
        {
          name: productName,
          categoryId: catRes.value.id,
          description:
            "Protetor solar hidratante sintético para testes de operação de entregas.",
          maxPerCart: 10,
        },
        { db: ctx.appDb },
      );
      if (!isOk(prodRes)) {
        throw new Error(`Failed to seed product: ${prodRes.error.message}`);
      }
      productId = prodRes.value.id;

      await ctx.appDb.insert(productImage).values({
        productId,
        storageKey: `products/${productId}/main.webp`,
        alt: productName,
        sort: 0,
        width: 400,
        height: 400,
        isPrimary: true,
      });

      await updateProductPrice(
        admin,
        { productId, priceCents: 4500 },
        { db: ctx.appDb },
      );
      await publishProduct(admin, { productId }, { db: ctx.appDb });

      for (const uid of [km60Id, morrotesId]) {
        await applyStock(ctx.appDb, {
          unitId: uid,
          productId,
          delta: 50,
          reason: "MANUAL_EDIT",
          actorId: admin.id,
          note: "Seed F3d-04",
        });
      }
    });

    async function createDeliveryOrder(options?: {
      unitSlug?: "km60" | "morrotes";
      slot?: { date: string; starts: string; ends: string };
      approx?: boolean;
      advanceTo?: "CONFIRMED" | "PAID" | "PREPARING" | "OUT_FOR_DELIVERY";
      dispatchNote?: string;
      jobQueue?: ReturnType<typeof createJobQueue>;
      clock?: ReturnType<typeof createFixedClock>;
      fakePayProvider?: FakePaymentProvider;
    }) {
      const unitSlug = options?.unitSlug ?? "km60";
      const slot = options?.slot ?? SLOT_A;
      const clock = options?.clock ?? createFixedClock(BASE_ISO);
      const fulfillmentProviders = makeFakeProviders(options?.approx ?? false);

      const placed = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "delivery",
          paymentMode: "online",
          contact: {
            name: "Mariana Costa",
            email: "mariana.entrega@example.test",
            phone: "(48) 99988-7766",
          },
          note: "Tocar interfone 202",
          acceptTerms: true,
          items: [{ productId, qty: 2 }],
          idempotencyKey: randomUUID(),
          delivery: {
            address: {
              cep: "88701000",
              number: "456",
              complement: "Casa B",
              reference: "Próximo à padaria",
            },
            slot,
          },
        },
        {
          db: ctx.appDb,
          clock,
          actor: { realm: "anon" },
          fulfillmentProviders,
          jobQueue: options?.jobQueue,
          clientIp: "127.0.0.1",
        },
      );
      if (!isOk(placed)) {
        throw new Error(
          `placeOrder failed: ${placed.error.code} ${placed.error.message}`,
        );
      }
      const { orderId, orderNumber, publicId } = placed.value;

      if (!options?.advanceTo) {
        return { orderId, orderNumber, publicId };
      }

      const staffForUnit =
        unitSlug === "km60" ? attendantKm60 : attendantMorrotes;
      const confirmed = await confirmOrder(staffForUnit, orderId, {
        db: ctx.appDb,
        clock,
        jobQueue: options?.jobQueue,
      });
      if (!isOk(confirmed)) {
        throw new Error(`confirmOrder failed: ${confirmed.error.message}`);
      }
      if (options.advanceTo === "CONFIRMED") {
        return { orderId, orderNumber, publicId };
      }

      // Pay via FakePaymentProvider + reconcile
      const fakeProvider = options?.fakePayProvider ?? new FakePaymentProvider();
      const pixRes = await createPixPayment(
        { realm: "anon" },
        { orderId },
        {
          db: ctx.appDb,
          clock,
          providers: { fake: fakeProvider },
          allowAccessLink: true,
        },
      );
      if (!isOk(pixRes)) {
        throw new Error(`createPixPayment failed: ${pixRes.error.message}`);
      }
      fakeProvider.simulatePaid(pixRes.value.providerRef);
      const clockAfter3Min = createFixedClock(
        new Date(clock.now().getTime() + 3 * 60_000).toISOString(),
      );
      await runReconcilePaymentsJob({
        db: ctx.appDb,
        clock: clockAfter3Min,
        jobQueue: options?.jobQueue,
        providers: { fake: fakeProvider },
      });

      if (options.advanceTo === "PAID") {
        return { orderId, orderNumber, publicId, fakeProvider };
      }

      const prep = await startPreparing(staffForUnit, orderId, {
        db: ctx.appDb,
        clock,
        jobQueue: options?.jobQueue,
      });
      if (!isOk(prep)) {
        throw new Error(`startPreparing failed: ${prep.error.message}`);
      }
      if (options.advanceTo === "PREPARING") {
        return { orderId, orderNumber, publicId, fakeProvider };
      }

      const outRes = await markOutForDelivery(staffForUnit, orderId, {
        db: ctx.appDb,
        clock,
        jobQueue: options?.jobQueue,
        dispatchNote: options.dispatchNote,
      });
      if (!isOk(outRes)) {
        throw new Error(`markOutForDelivery failed: ${outRes.error.message}`);
      }
      return { orderId, orderNumber, publicId, fakeProvider };
    }

    it("AC-1: schedule view reflects active bookings vs capacity, ignores released, and handles SP day rollover", async () => {
      const o1 = await createDeliveryOrder({
        slot: SLOT_A,
        advanceTo: "CONFIRMED",
      });
      const o2 = await createDeliveryOrder({ slot: SLOT_A }); // tentative
      const o3 = await createDeliveryOrder({ slot: SLOT_B }); // will be rejected -> released

      await rejectOrder(
        attendantKm60,
        { orderId: o3.orderId, reasonCode: "customer_request" },
        { db: ctx.appDb, clock: createFixedClock(BASE_ISO) },
      );

      // Verify day rollover: 2026-12-10T01:30:00Z is still 2026-12-09 22:30 BRT
      const rolloverClock = createFixedClock("2026-12-10T01:30:00.000Z");
      const dayRes = await getDeliverySlotSchedule(
        attendantKm60,
        { unitId: km60Id, view: "day" },
        { db: ctx.appDb, clock: rolloverClock },
      );
      expect(isOk(dayRes)).toBe(true);
      if (!isOk(dayRes)) return;

      expect(dayRes.value.anchorDate).toBe("2026-12-09");
      expect(dayRes.value.days).toHaveLength(1);
      const wed = dayRes.value.days[0]!;
      expect(wed.slots).toHaveLength(2);
      expect(wed.slots[0]).toMatchObject({
        starts: "14:00",
        ends: "16:00",
        bookedCount: 2,
        capacity: 2,
        remainingCapacity: 0,
        isFull: true,
      });
      // Rejected booking in SLOT_B is released and does NOT count
      expect(wed.slots[1]).toMatchObject({
        starts: "16:00",
        ends: "18:00",
        bookedCount: 0,
        capacity: 2,
        remainingCapacity: 2,
        isFull: false,
      });

      // Week view starts Monday 2026-12-07 .. Sunday 2026-12-13
      const weekRes = await getDeliverySlotSchedule(
        attendantKm60,
        { unitId: km60Id, view: "week", date: "2026-12-09" },
        { db: ctx.appDb, clock: rolloverClock },
      );
      expect(isOk(weekRes)).toBe(true);
      if (isOk(weekRes)) {
        expect(weekRes.value.startDate).toBe("2026-12-07");
        expect(weekRes.value.endDate).toBe("2026-12-13");
        expect(weekRes.value.days).toHaveLength(7);
      }

      expect(o1.orderId).not.toBe(o2.orderId);
    });

    it("AC-2: reschedule refuses full/same/past/invalid-status slots, atomically swaps free slots, serializes last spot, and cross-reschedules without deadlock", async () => {
      const clock = createFixedClock(BASE_ISO);
      const transport = new MemoryTransport();
      const jobQueue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(jobQueue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: {
          transport,
          from: "Santa Luzia <nao-responda@example.test>",
          baseUrl: "https://loja.example.test",
        },
      });

      // Fill SLOT_B to capacity (2)
      const b1 = await createDeliveryOrder({ slot: SLOT_B, advanceTo: "PAID" });
      const b2 = await createDeliveryOrder({ slot: SLOT_B, advanceTo: "PAID" });
      const a1 = await createDeliveryOrder({
        slot: SLOT_A,
        advanceTo: "PREPARING",
      });

      // 1. Same slot -> refused (ValidationError), no email
      const sameRes = await rescheduleDelivery(
        attendantKm60,
        { orderId: a1.orderId, slot: SLOT_A },
        { db: ctx.appDb, clock, jobQueue },
      );
      expect(isErr(sameRes)).toBe(true);
      if (isErr(sameRes)) expect(sameRes.error.code).toBe("ValidationError");

      // 2. Full slot -> refused (SlotUnavailable), old booking intact
      const fullRes = await rescheduleDelivery(
        attendantKm60,
        { orderId: a1.orderId, slot: SLOT_B },
        { db: ctx.appDb, clock, jobQueue },
      );
      expect(isErr(fullRes)).toBe(true);
      if (isErr(fullRes)) expect(fullRes.error.code).toBe("SlotUnavailable");

      // 3. Past slot and within leadTime -> refused
      const pastClock = createFixedClock("2026-12-09T17:30:00.000Z"); // 14:30 BRT
      const pastRes = await rescheduleDelivery(
        attendantKm60,
        { orderId: b1.orderId, slot: SLOT_A },
        { db: ctx.appDb, clock: pastClock, jobQueue },
      );
      expect(isErr(pastRes)).toBe(true);

      const leadTimeClock = createFixedClock("2026-12-09T16:30:00.000Z"); // 13:30 BRT (< 60 min before 14:00)
      const leadRes = await rescheduleDelivery(
        attendantKm60,
        { orderId: b1.orderId, slot: SLOT_A },
        { db: ctx.appDb, clock: leadTimeClock, jobQueue },
      );
      expect(isErr(leadRes)).toBe(true);

      // 4. Cross-reschedule concurrently without deadlock (A->B and B->A)
      await cancelOrder(
        managerKm60,
        { orderId: b2.orderId, reasonCode: "customer_request" },
        { db: ctx.appDb, clock },
      );
      const [crossA, crossB] = await Promise.all([
        rescheduleDelivery(
          attendantKm60,
          { orderId: a1.orderId, slot: SLOT_B },
          { db: ctx.appDb, clock, jobQueue },
        ),
        rescheduleDelivery(
          attendantKm60,
          { orderId: b1.orderId, slot: SLOT_A },
          { db: ctx.appDb, clock, jobQueue },
        ),
      ]);
      expect(isOk(crossA)).toBe(true);
      expect(isOk(crossB)).toBe(true);

      // Optimistic lock: stale revision after reschedule is rejected with StaleTransition
      if (isOk(crossA)) {
        expect(crossA.value.order.revision).toBe(1);
        const staleRes = await rescheduleDelivery(
          attendantKm60,
          {
            orderId: a1.orderId,
            slot: SLOT_A,
            expectedRevision: 0,
          },
          { db: ctx.appDb, clock, jobQueue },
        );
        expect(isErr(staleRes)).toBe(true);
        if (isErr(staleRes)) {
          expect(staleRes.error.code).toBe("StaleTransition");
        }
      }

      // Verify audit_log & domain_event (PII-free) and single rescheduled email per order
      const audits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entityId, a1.orderId),
            eq(auditLog.action, "order.rescheduled"),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(JSON.stringify(audits[0]!.payload)).not.toContain("Mariana");
      expect(JSON.stringify(audits[0]!.payload)).not.toContain("Palmeiras");

      const events = await ctx.appDb
        .select()
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.aggregateId, a1.orderId),
            eq(domainEvent.eventType, "order.rescheduled"),
          ),
        );
      expect(events).toHaveLength(1);

      await drainQueue(jobQueue, 20);
      const rescheduledEmails = transport.sent.filter((m) =>
        m.subject.includes("Janela de entrega alterada"),
      );
      expect(rescheduledEmails).toHaveLength(2);
      for (const mail of rescheduledEmails) {
        expect(mail.text).toContain("Rua das Palmeiras — Centro, Tubarão/SC");
        expect(mail.text).not.toContain("456");
        expect(mail.text).not.toContain(productName);
      }

      // A->B->A round-trip reschedule still enqueues a new email (keyed by revision, not destination slot)
      const backToA = await rescheduleDelivery(
        attendantKm60,
        { orderId: a1.orderId, slot: SLOT_A, expectedRevision: 1 },
        { db: ctx.appDb, clock, jobQueue },
      );
      expect(isOk(backToA)).toBe(true);
      const backToB = await rescheduleDelivery(
        attendantKm60,
        { orderId: a1.orderId, slot: SLOT_B, expectedRevision: 2 },
        { db: ctx.appDb, clock, jobQueue },
      );
      expect(isOk(backToB)).toBe(true);
      await drainQueue(jobQueue, 20);
      const rescheduledAfterRoundTrip = transport.sent.filter((m) =>
        m.subject.includes("Janela de entrega alterada"),
      );
      expect(rescheduledAfterRoundTrip).toHaveLength(4);

      // 5. Concurrent race for the last remaining spot in SLOT_B (1/2 occupied by a1)
      const c1 = await createDeliveryOrder({ slot: SLOT_A, advanceTo: "PAID" });
      const [race1, race2] = await Promise.all([
        rescheduleDelivery(
          attendantKm60,
          { orderId: b1.orderId, slot: SLOT_B },
          { db: ctx.appDb, clock, jobQueue },
        ),
        rescheduleDelivery(
          attendantKm60,
          { orderId: c1.orderId, slot: SLOT_B },
          { db: ctx.appDb, clock, jobQueue },
        ),
      ]);
      const successes = [race1, race2].filter(isOk);
      const failures = [race1, race2].filter(isErr);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0]!.error.code).toBe("SlotUnavailable");

      // 6. Invalid status: OUT_FOR_DELIVERY refuses reschedule
      await markOutForDelivery(attendantKm60, a1.orderId, {
        db: ctx.appDb,
        clock,
      });
      const outReschedule = await rescheduleDelivery(
        attendantKm60,
        { orderId: a1.orderId, slot: SLOT_A },
        { db: ctx.appDb, clock },
      );
      expect(isErr(outReschedule)).toBe(true);
      if (isErr(outReschedule)) {
        expect(outReschedule.error.code).toBe("InvalidTransition");
      }
    });

    it("AC-3: failed attempt keeps OUT_FOR_DELIVERY, logs audit/event without note, stays hidden from public/email, and allows complete or cancel+refund", async () => {
      const clock = createFixedClock(BASE_ISO);
      const transport = new MemoryTransport();
      const jobQueue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(jobQueue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: {
          transport,
          from: "Santa Luzia <nao-responda@example.test>",
          baseUrl: "https://loja.example.test",
        },
      });

      const o1 = await createDeliveryOrder({
        slot: SLOT_A,
        advanceTo: "PREPARING",
        jobQueue,
      });

      // Refused before OUT_FOR_DELIVERY
      const preAttempt = await recordDeliveryAttemptFailed(
        attendantKm60,
        { orderId: o1.orderId, note: "Não deveria funcionar" },
        { db: ctx.appDb, clock },
      );
      expect(isErr(preAttempt)).toBe(true);

      await markOutForDelivery(attendantKm60, o1.orderId, {
        db: ctx.appDb,
        clock,
        jobQueue,
        dispatchNote: "Motoboy Pedro (48) 98888-1111",
      });
      await drainQueue(jobQueue, 20);
      const emailCountBeforeAttempt = transport.sent.length;

      const attempt1 = await recordDeliveryAttemptFailed(
        attendantKm60,
        { orderId: o1.orderId, note: "Portão trancado, vizinho avisado" },
        { db: ctx.appDb, clock },
      );
      expect(isOk(attempt1)).toBe(true);
      if (!isOk(attempt1)) return;
      expect(attempt1.value.order.status).toBe("OUT_FOR_DELIVERY");
      expect(attempt1.value.attemptCount).toBe(1);

      await drainQueue(jobQueue, 10);
      expect(transport.sent.length).toBe(emailCountBeforeAttempt);

      const audits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entityId, o1.orderId),
            eq(auditLog.action, "order.delivery_attempt_failed"),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0]!.payload).toMatchObject({ attemptCount: 1 });
      expect(JSON.stringify(audits[0]!.payload)).not.toContain("Portão");

      const events = await ctx.appDb
        .select()
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.aggregateId, o1.orderId),
            eq(domainEvent.eventType, "order.delivery_attempt_failed"),
          ),
        );
      expect(events).toHaveLength(1);
      expect(events[0]!.payload).toMatchObject({ attemptCount: 1 });
      expect(JSON.stringify(events[0]!.payload)).not.toContain("Portão");

      // Staff detail timeline includes the failed attempt and note
      const staffDetail = await getStaffOrderDetail(
        attendantKm60,
        o1.orderNumber,
        { db: ctx.appDb, clock },
      );
      expect(isOk(staffDetail)).toBe(true);
      if (isOk(staffDetail)) {
        expect(staffDetail.value.deliveryAttemptsCount).toBe(1);
        expect(staffDetail.value.dispatchNote).toBe(
          "Motoboy Pedro (48) 98888-1111",
        );
        const attemptEntry = staffDetail.value.history.find(
          (h) => h.entryKind === "delivery_attempt_failed",
        );
        expect(attemptEntry?.note).toBe("Portão trancado, vizinho avisado");
        expect(attemptEntry?.attemptNumber).toBe(1);
      }

      // Public timeline does NOT include the failed attempt or note
      const pubDetail = await getPublicOrderByViewer(
        o1.publicId,
        {
          orderId: o1.orderId,
          publicId: o1.publicId,
          scopes: ["view"],
          via: "token",
        },
        { db: ctx.appDb },
      );
      expect(isOk(pubDetail)).toBe(true);
      if (isOk(pubDetail)) {
        const outEntries = pubDetail.value.timeline.filter(
          (t) => t.status === "OUT_FOR_DELIVERY",
        );
        expect(outEntries).toHaveLength(1);
        expect(JSON.stringify(pubDetail.value)).not.toContain("Portão");
        expect(JSON.stringify(pubDetail.value)).not.toContain("Motoboy Pedro");
      }

      // Complete succeeds after failed attempt
      const completed = await completeOrder(attendantKm60, o1.orderId, {
        db: ctx.appDb,
        clock,
      });
      expect(isOk(completed)).toBe(true);
      if (isOk(completed)) expect(completed.value.status).toBe("COMPLETED");

      // Second order: failed attempt followed by cancel -> full refund including shipping + slot released
      const fakeProvider = new FakePaymentProvider();
      const o2 = await createDeliveryOrder({
        slot: SLOT_B,
        advanceTo: "OUT_FOR_DELIVERY",
        fakePayProvider: fakeProvider,
      });
      await recordDeliveryAttemptFailed(
        attendantKm60,
        { orderId: o2.orderId, note: "Endereço não localizado" },
        { db: ctx.appDb, clock },
      );

      const cancelled = await cancelOrder(
        managerKm60,
        {
          orderId: o2.orderId,
          reasonCode: "other",
          returnStock: true,
        },
        { db: ctx.appDb, clock },
      );
      expect(isOk(cancelled)).toBe(true);

      const [bookingRow] = await ctx.appDb
        .select()
        .from(deliverySlotBooking)
        .where(eq(deliverySlotBooking.orderId, o2.orderId));
      expect(bookingRow?.status).toBe("released");

      const [refundRow] = await ctx.appDb
        .select()
        .from(refund)
        .where(eq(refund.orderId, o2.orderId));
      expect(refundRow).toBeDefined();
      expect(refundRow!.amountCents).toBe(9800); // subtotal 9000 + shipping 800

      await processRefund(refundRow!.id, {
        db: ctx.appDb,
        clock,
        providers: { fake: fakeProvider },
      });

      const [finalOrder] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, o2.orderId));
      expect(finalOrder?.status).toBe("REFUNDED");
      expect(finalOrder?.refundedCents).toBe(9800);
    });

    it("AC-4: cross-unit attendant receives NotFound (404) on schedule, list, sheet, and all delivery mutations", async () => {
      const clock = createFixedClock(BASE_ISO);
      const oKm60 = await createDeliveryOrder({
        unitSlug: "km60",
        slot: SLOT_A,
        advanceTo: "PREPARING",
      });
      const fakeOrderId = randomUUID();

      const schedCross = await getDeliverySlotSchedule(
        attendantMorrotes,
        { unitId: km60Id, view: "day" },
        { db: ctx.appDb, clock },
      );
      expect(isErr(schedCross) && schedCross.error.code).toBe("NOT_FOUND");

      const listCross = await listStaffDeliveryOrders(
        attendantMorrotes,
        { unitId: km60Id },
        { db: ctx.appDb },
      );
      expect(isErr(listCross) && listCross.error.code).toBe("NotFound");

      const listOwn = await listStaffDeliveryOrders(
        attendantMorrotes,
        {},
        { db: ctx.appDb },
      );
      expect(isOk(listOwn) && listOwn.value.items).toHaveLength(0);

      const sheetCross = await getStaffDeliverySheet(
        attendantMorrotes,
        oKm60.orderNumber,
        { db: ctx.appDb },
      );
      const sheetMissing = await getStaffDeliverySheet(
        attendantMorrotes,
        "SL-999999",
        { db: ctx.appDb },
      );
      expect(isErr(sheetCross) && sheetCross.error).toEqual(
        isErr(sheetMissing) && sheetMissing.error,
      );

      const outCross = await markOutForDelivery(
        attendantMorrotes,
        oKm60.orderId,
        { db: ctx.appDb, clock },
      );
      const outMissing = await markOutForDelivery(
        attendantMorrotes,
        fakeOrderId,
        { db: ctx.appDb, clock },
      );
      expect(isErr(outCross) && outCross.error).toEqual(
        isErr(outMissing) && outMissing.error,
      );

      const attemptCross = await recordDeliveryAttemptFailed(
        attendantMorrotes,
        { orderId: oKm60.orderId, note: "Teste" },
        { db: ctx.appDb, clock },
      );
      const attemptMissing = await recordDeliveryAttemptFailed(
        attendantMorrotes,
        { orderId: fakeOrderId, note: "Teste" },
        { db: ctx.appDb, clock },
      );
      expect(isErr(attemptCross) && attemptCross.error).toEqual(
        isErr(attemptMissing) && attemptMissing.error,
      );

      const reschedCross = await rescheduleDelivery(
        attendantMorrotes,
        { orderId: oKm60.orderId, slot: SLOT_B },
        { db: ctx.appDb, clock },
      );
      const reschedMissing = await rescheduleDelivery(
        attendantMorrotes,
        { orderId: fakeOrderId, slot: SLOT_B },
        { db: ctx.appDb, clock },
      );
      expect(isErr(reschedCross) && reschedCross.error).toEqual(
        isErr(reschedMissing) && reschedMissing.error,
      );
    });

    it("AC-5 & AC-6: delivery sheet contains only courier essentials (404 for pickup) and out_for_delivery email is idempotent without product/dispatchNote", async () => {
      const clock = createFixedClock(BASE_ISO);
      const transport = new MemoryTransport();
      const jobQueue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(jobQueue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: {
          transport,
          from: "Santa Luzia <nao-responda@example.test>",
          baseUrl: "https://loja.example.test",
        },
      });

      const o = await createDeliveryOrder({
        slot: SLOT_A,
        approx: true,
        advanceTo: "OUT_FOR_DELIVERY",
        dispatchNote: "Motoboy Lucas (48) 97777-2222",
        jobQueue,
      });

      await drainQueue(jobQueue, 20);
      const outEmails = transport.sent.filter((m) =>
        m.subject.includes("saiu para entrega"),
      );
      expect(outEmails).toHaveLength(1);
      const outMail = outEmails[0]!;
      expect(outMail.text).toContain("09/12/2026, 14:00–16:00");
      expect(outMail.text).toContain("Rua das Palmeiras — Centro, Tubarão/SC");
      expect(outMail.text).not.toContain("456");
      expect(outMail.text).not.toContain(productName);
      expect(outMail.text).not.toContain("Motoboy Lucas");
      expect(outMail.html).not.toContain(productName);
      expect(outMail.html).not.toContain("Motoboy Lucas");

      const sheetRes = await getStaffDeliverySheet(
        attendantKm60,
        o.orderNumber,
        { db: ctx.appDb },
      );
      expect(isOk(sheetRes)).toBe(true);
      if (isOk(sheetRes)) {
        const s = sheetRes.value;
        expect(s.paidOnline).toBe(true);
        expect(s.addressLine1).toContain("Rua das Palmeiras, 456");
        expect(s.addressReference).toBe("Próximo à padaria");
        expect(s.contactPhone).toBe("(48) 99988-7766");
        expect(s.customerNote).toBe("Tocar interfone 202");
        expect(s.dispatchNote).toBe("Motoboy Lucas (48) 97777-2222");
        expect(s.totalUnits).toBe(2);
        expect(s.itemLinesCount).toBe(1);
        expect(s.googleMapsUrl).toMatch(
          /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/,
        );
        expect(s.whatsappUrl).toMatch(/^https:\/\/wa\.me\/5548999887766\?text=/);
        const serialized = JSON.stringify(s);
        expect(serialized).not.toContain("mariana.entrega@example.test");
        expect(serialized).not.toContain(productName);
        expect(serialized).not.toContain("9800");
        expect(serialized).not.toContain("4500");
      }

      // Pickup order has no delivery sheet (404)
      const pickupPlaced = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "João Retirada",
            email: "joao.retirada@example.test",
            phone: "(48) 99111-2222",
          },
          acceptTerms: true,
          items: [{ productId, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          clock,
          actor: { realm: "anon" },
          clientIp: "127.0.0.1",
        },
      );
      expect(isOk(pickupPlaced)).toBe(true);
      if (isOk(pickupPlaced)) {
        const pickupSheet = await getStaffDeliverySheet(
          attendantKm60,
          pickupPlaced.value.orderNumber,
          { db: ctx.appDb },
        );
        expect(isErr(pickupSheet) && pickupSheet.error.code).toBe("NotFound");
      }

      const listRes = await listStaffDeliveryOrders(
        attendantKm60,
        { unitId: km60Id },
        { db: ctx.appDb },
      );
      expect(isOk(listRes)).toBe(true);
      if (isOk(listRes)) {
        const found = listRes.value.items.find((i) => i.id === o.orderId);
        expect(found?.deliveryApprox).toBe(true);
        expect(found?.deliveryDistanceM).toBeGreaterThan(0);
        expect(found?.shippingCents).toBe(800);
      }

      const rows = await ctx.appDb
        .select({ id: order.id })
        .from(order)
        .where(inArray(order.id, [o.orderId]));
      expect(rows).toHaveLength(1);
    });

    it("REV-4: getAvailableDeliverySlotsForStaff enforces unit authorization in domain with uniform NOT_FOUND for cross-unit and non-existent units", async () => {
      const clock = createFixedClock(BASE_ISO);
      const nonExistentUnitId = randomUUID();

      // Attendant of KM 60 querying Morrotes (unit B) vs non-existent unit -> identical NOT_FOUND
      const crossUnitRes = await getAvailableDeliverySlotsForStaff(
        attendantKm60,
        morrotesId,
        { db: ctx.appDb, clock },
      );
      const nonExistentRes = await getAvailableDeliverySlotsForStaff(
        attendantKm60,
        nonExistentUnitId,
        { db: ctx.appDb, clock },
      );

      expect(isErr(crossUnitRes)).toBe(true);
      expect(isErr(nonExistentRes)).toBe(true);
      if (isErr(crossUnitRes) && isErr(nonExistentRes)) {
        expect(crossUnitRes.error).toEqual({
          code: "NOT_FOUND",
          message: "Unidade não encontrada.",
        });
        expect(nonExistentRes.error).toEqual(crossUnitRes.error);
      }

      // Admin querying non-existent unit also receives identical NOT_FOUND
      const adminNonExistentRes = await getAvailableDeliverySlotsForStaff(
        admin,
        nonExistentUnitId,
        { db: ctx.appDb, clock },
      );
      expect(isErr(adminNonExistentRes)).toBe(true);
      if (isErr(adminNonExistentRes) && isErr(crossUnitRes)) {
        expect(adminNonExistentRes.error).toEqual(crossUnitRes.error);
      }

      // Attendant of own unit (KM 60) and Admin both receive the available slots
      const ownUnitRes = await getAvailableDeliverySlotsForStaff(
        attendantKm60,
        km60Id,
        { db: ctx.appDb, clock },
      );
      const adminOwnUnitRes = await getAvailableDeliverySlotsForStaff(
        admin,
        km60Id,
        { db: ctx.appDb, clock },
      );

      expect(isOk(ownUnitRes)).toBe(true);
      expect(isOk(adminOwnUnitRes)).toBe(true);
      if (isOk(ownUnitRes) && isOk(adminOwnUnitRes)) {
        expect(ownUnitRes.value.deliveryEnabled).toBe(true);
        expect(ownUnitRes.value.slots.length).toBeGreaterThan(0);
        expect(adminOwnUnitRes.value).toEqual(ownUnitRes.value);
      }
    });
  },
);
