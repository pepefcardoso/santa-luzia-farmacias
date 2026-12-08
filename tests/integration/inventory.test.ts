import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isErr, isOk } from "@/lib/result";
import { createCategory, createProduct } from "@/modules/catalog/commands";
import type { StaffActor } from "@/modules/identity/dto";
import {
  adjustReservation,
  applyStock,
  commitReservation,
  expireReservations,
  releaseReservation,
  reserve,
  setUnitProductStock,
} from "@/modules/inventory/commands";
import {
  getAvailabilityMap,
  getStock,
  listMovements,
} from "@/modules/inventory/queries";
import { stockLevel, stockMovement } from "@/modules/inventory/schema";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaffActor(
  role: "attendant" | "manager" | "admin",
  unitIds: string[],
): StaffActor {
  return {
    realm: "staff",
    id: `staff-${role}-inv-test`,
    name: `Test ${role}`,
    email: `${role}@example.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

describe.skipIf(!hasDatabase)(
  "F2-04: inventory ledger, reservations, concurrency, and RBAC (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    const admin = makeStaffActor("admin", []);

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    async function makeProduct(name: string) {
      const cat = await createCategory(
        admin,
        { name: `Cat ${name}`, sellable: true, published: true },
        { db: ctx.appDb },
      );
      if (!isOk(cat)) throw new Error(cat.error.message);

      const prod = await createProduct(
        admin,
        {
          name,
          description:
            "Descrição cosmética válida com mais de trinta caracteres.",
          categoryId: cat.value.id,
        },
        { db: ctx.appDb },
      );
      if (!isOk(prod)) throw new Error(prod.error.message);
      return prod.value;
    }

    it("F2-04 AC-1, AC-2, AC-6, AC-13: first write with expectedVersion=0, conflict on repeat, negative rejected, append-only movement, no DELETE on stock_level", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "inv-unit-a" });
      const prod = await makeProduct("Shampoo Neutro 400 ml");

      // AC-13: First write with expectedVersion = 0 succeeds (missing row = stock 0, version 0)
      const first = await setUnitProductStock(
        admin,
        {
          unitId: unitA.id,
          productId: prod.id,
          newOnHand: 10,
          expectedVersion: 0,
          note: "Contagem inicial",
        },
        { db: ctx.appDb },
      );
      expect(isOk(first)).toBe(true);
      if (!isOk(first)) return;
      expect(first.value.before).toBe(0);
      expect(first.value.after).toBe(10);
      expect(first.value.delta).toBe(10);
      expect(first.value.version).toBe(1);

      // AC-6 & AC-13: Repeating with expectedVersion = 0 returns VERSION_CONFLICT with currentOnHand
      const conflict = await setUnitProductStock(
        admin,
        {
          unitId: unitA.id,
          productId: prod.id,
          newOnHand: 20,
          expectedVersion: 0,
        },
        { db: ctx.appDb },
      );
      expect(isErr(conflict)).toBe(true);
      if (isErr(conflict)) {
        expect(conflict.error.code).toBe("VERSION_CONFLICT");
        expect(conflict.error.currentOnHand).toBe(10);
        expect(conflict.error.currentVersion).toBe(1);
      }

      // AC-1: Delta resulting in negative stock is rejected without modifying DB
      const neg = await ctx.appDb.transaction((tx) =>
        applyStock(tx, {
          unitId: unitA.id,
          productId: prod.id,
          delta: -15,
          reason: "MANUAL_EDIT",
          actorId: admin.id,
        }),
      );
      expect(isErr(neg) && neg.error.code === "NEGATIVE_STOCK").toBe(true);

      // AC-2: Exactly 1 movement recorded; UPDATE/DELETE on stock_movement fail for `app`
      const movements = await listMovements(
        admin,
        { productId: prod.id, unitId: unitA.id },
        { db: ctx.appDb },
      );
      expect(isOk(movements) && movements.value.length === 1).toBe(true);

      const expectPgError = async (
        run: () => Promise<unknown>,
        pattern: RegExp,
      ) => {
        let caught: unknown = null;
        try {
          await run();
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeTruthy();
        const msg = String(
          (caught as { cause?: { message?: string } })?.cause?.message ??
            (caught as Error)?.message ??
            caught,
        );
        expect(msg).toMatch(pattern);
      };

      const moveId = isOk(movements) ? movements.value[0]!.id : "";
      await expectPgError(
        () =>
          ctx.appDb
            .update(stockMovement)
            .set({ note: "tampered" })
            .where(eq(stockMovement.id, moveId)),
        /permission denied|append-only/i,
      );

      await expectPgError(
        () =>
          ctx.appDb.delete(stockMovement).where(eq(stockMovement.id, moveId)),
        /permission denied|append-only/i,
      );

      // REVOKE DELETE on stock_level
      await expectPgError(
        () =>
          ctx.appDb
            .delete(stockLevel)
            .where(
              and(
                eq(stockLevel.unitId, unitA.id),
                eq(stockLevel.productId, prod.id),
              ),
            ),
        /permission denied/i,
      );
    });

    it("F2-04 AC-7: attendant of unit A is denied editing or viewing unit B (IDOR)", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "idor-unit-a" });
      const unitB = await makeUnitWithProfile(ctx, { slug: "idor-unit-b" });
      const prod = await makeProduct("Creme Corporal 200 g");
      const attendantA = makeStaffActor("attendant", [unitA.id]);

      const editOwn = await setUnitProductStock(
        attendantA,
        { unitId: unitA.id, productId: prod.id, newOnHand: 5, expectedVersion: 0 },
        { db: ctx.appDb },
      );
      expect(isOk(editOwn)).toBe(true);

      const editOther = await setUnitProductStock(
        attendantA,
        { unitId: unitB.id, productId: prod.id, newOnHand: 5, expectedVersion: 0 },
        { db: ctx.appDb },
      );
      expect(isErr(editOther) && editOther.error.code === "FORBIDDEN").toBe(true);

      // getStock returns ONLY unitA for attendantA
      const visible = await getStock(attendantA, prod.id, { db: ctx.appDb });
      expect(isOk(visible)).toBe(true);
      if (isOk(visible)) {
        expect(visible.value.map((s) => s.unitId)).toEqual([unitA.id]);
      }
    });

    it("F2-04 AC-3: 20 concurrent reservations of 1 unit over on_hand = 10 yield exactly 10 successes", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "conc-unit-a" });
      const prod = await makeProduct("Protetor Solar FPS 50");

      await setUnitProductStock(
        admin,
        { unitId: unitA.id, productId: prod.id, newOnHand: 10, expectedVersion: 0 },
        { db: ctx.appDb },
      );

      const now = new Date("2026-12-03T18:00:00.000Z");
      const expiresAt = new Date("2026-12-03T19:00:00.000Z");

      const attempts = await Promise.all(
        Array.from({ length: 20 }, () =>
          ctx.appDb.transaction((tx) =>
            reserve(tx, {
              unitId: unitA.id,
              referenceType: "order",
              referenceId: randomUUID(),
              lines: [{ productId: prod.id, qty: 1 }],
              expiresAt,
              now,
            }),
          ),
        ),
      );

      expect(attempts.filter((r) => isOk(r))).toHaveLength(10);
      expect(attempts.filter((r) => isErr(r))).toHaveLength(10);
    });

    it("F2-04 AC-10: 20 pairs of opposite-order concurrent 2-line reservations complete with zero deadlocks and no negative stock", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "deadlock-unit" });
      const prod1 = await makeProduct("Produto Alpha 100 ml");
      const prod2 = await makeProduct("Produto Beta 100 ml");

      await setUnitProductStock(
        admin,
        { unitId: unitA.id, productId: prod1.id, newOnHand: 25, expectedVersion: 0 },
        { db: ctx.appDb },
      );
      await setUnitProductStock(
        admin,
        { unitId: unitA.id, productId: prod2.id, newOnHand: 25, expectedVersion: 0 },
        { db: ctx.appDb },
      );

      const now = new Date("2026-12-03T18:00:00.000Z");
      const expiresAt = new Date("2026-12-03T19:00:00.000Z");

      const tasks = Array.from({ length: 20 }, () => [
        ctx.appDb.transaction((tx) =>
          reserve(tx, {
            unitId: unitA.id,
            referenceType: "order",
            referenceId: randomUUID(),
            lines: [
              { productId: prod1.id, qty: 1 },
              { productId: prod2.id, qty: 1 },
            ],
            expiresAt,
            now,
          }),
        ),
        ctx.appDb.transaction((tx) =>
          reserve(tx, {
            unitId: unitA.id,
            referenceType: "order",
            referenceId: randomUUID(),
            lines: [
              { productId: prod2.id, qty: 1 },
              { productId: prod1.id, qty: 1 },
            ],
            expiresAt,
            now,
          }),
        ),
      ]).flat();

      const results = await Promise.all(tasks);
      expect(results.filter((r) => isOk(r))).toHaveLength(25);
      expect(results.filter((r) => isErr(r))).toHaveLength(15);
    });

    it("F2-04 AC-4, AC-5, AC-11, AC-12: commit/release/expire, expired reservation ignored & commit fails, adjustReservation only reduces", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "lifecycle-unit" });
      const prod = await makeProduct("Sabonete Líquido 250 ml");

      // Missing stock_level row -> reserve fails with INSUFFICIENT_STOCK
      const t0 = new Date("2026-12-03T18:00:00.000Z");
      const noRowRes = await ctx.appDb.transaction((tx) =>
        reserve(tx, {
          unitId: unitA.id,
          referenceType: "order",
          referenceId: randomUUID(),
          lines: [{ productId: prod.id, qty: 1 }],
          expiresAt: new Date(t0.getTime() + 60_000),
          now: t0,
        }),
      );
      expect(isErr(noRowRes) && noRowRes.error.code === "INSUFFICIENT_STOCK").toBe(
        true,
      );

      await setUnitProductStock(
        admin,
        { unitId: unitA.id, productId: prod.id, newOnHand: 5, expectedVersion: 0 },
        { db: ctx.appDb },
      );

      // Reserve 5 units expiring at t0 + 10 min
      const expiredOrderId = randomUUID();
      const res1 = await ctx.appDb.transaction((tx) =>
        reserve(tx, {
          unitId: unitA.id,
          referenceType: "order",
          referenceId: expiredOrderId,
          lines: [{ productId: prod.id, qty: 5 }],
          expiresAt: new Date(t0.getTime() + 10 * 60_000),
          now: t0,
        }),
      );
      expect(isOk(res1)).toBe(true);

      // AC-11: At t1 = t0 + 15 min, reservation is expired -> does NOT reduce availability and commit fails
      const t1 = new Date(t0.getTime() + 15 * 60_000);
      const availAfterExpiry = await getAvailabilityMap(unitA.id, [prod.id], {
        db: ctx.appDb,
        clock: { now: () => t1 },
      });
      expect(availAfterExpiry[prod.id]).toBe("available");

      const commitExpired = await ctx.appDb.transaction((tx) =>
        commitReservation(tx, {
          referenceType: "order",
          referenceId: expiredOrderId,
          now: t1,
        }),
      );
      expect(
        isErr(commitExpired) && commitExpired.error.code === "RESERVATION_EXPIRED",
      ).toBe(true);

      // AC-5: expireReservations cleans up expired ones
      const expRes = await ctx.appDb.transaction((tx) =>
        expireReservations(tx, t1),
      );
      expect(expRes.expiredCount).toBe(1);

      // Reserve 4 units for a new order at t1
      const activeOrderId = randomUUID();
      const res2 = await ctx.appDb.transaction((tx) =>
        reserve(tx, {
          unitId: unitA.id,
          referenceType: "order",
          referenceId: activeOrderId,
          lines: [{ productId: prod.id, qty: 4 }],
          expiresAt: new Date(t1.getTime() + 30 * 60_000),
          now: t1,
        }),
      );
      expect(isOk(res2)).toBe(true);

      // AC-12: adjustReservation rejects increasing quantity (4 -> 5)
      const incRes = await ctx.appDb.transaction((tx) =>
        adjustReservation(tx, {
          referenceType: "order",
          referenceId: activeOrderId,
          lines: [{ productId: prod.id, qty: 5 }],
          now: t1,
        }),
      );
      expect(
        isErr(incRes) && incRes.error.code === "INVALID_ADJUSTMENT",
      ).toBe(true);

      // AC-12: adjustReservation reducing 4 -> 2 frees 2 units immediately
      const decRes = await ctx.appDb.transaction((tx) =>
        adjustReservation(tx, {
          referenceType: "order",
          referenceId: activeOrderId,
          lines: [{ productId: prod.id, qty: 2 }],
          now: t1,
        }),
      );
      expect(isOk(decRes)).toBe(true);

      // AC-4: commitReservation deducts final qty (2) from on_hand (5 -> 3) with ORDER_PICKED
      const committed = await ctx.appDb.transaction((tx) =>
        commitReservation(tx, {
          referenceType: "order",
          referenceId: activeOrderId,
          actorId: admin.id,
          now: t1,
        }),
      );
      expect(isOk(committed)).toBe(true);
      if (isOk(committed)) {
        expect(committed.value.applied[0]?.before).toBe(5);
        expect(committed.value.applied[0]?.after).toBe(3);
        expect(committed.value.shortfall).toEqual([]);
      }

      // AC-4: releaseReservation leaves on_hand unchanged
      const relOrderId = randomUUID();
      await ctx.appDb.transaction((tx) =>
        reserve(tx, {
          unitId: unitA.id,
          referenceType: "order",
          referenceId: relOrderId,
          lines: [{ productId: prod.id, qty: 2 }],
          expiresAt: new Date(t1.getTime() + 30 * 60_000),
          now: t1,
        }),
      );
      const released = await ctx.appDb.transaction((tx) =>
        releaseReservation(tx, {
          referenceType: "order",
          referenceId: relOrderId,
          now: t1,
        }),
      );
      expect(isOk(released) && released.value.releasedCount === 1).toBe(true);

      const finalStock = await getStock(admin, prod.id, {
        db: ctx.appDb,
        clock: { now: () => t1 },
      });
      expect(isOk(finalStock)).toBe(true);
      if (isOk(finalStock)) {
        const row = finalStock.value.find((s) => s.unitId === unitA.id);
        expect(row?.onHand).toBe(3);
        expect(row?.reserved).toBe(0);
      }
    });

    it("F2-04 AC-14, AC-15, AC-16: commit clamps shortfall to 0 with note, applyStock below reserved warns, and bounds > 100000 / < 0 are rejected", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "shortfall-unit" });
      const prod = await makeProduct("Desodorante 150 ml");

      // AC-16: 100001 and -1 rejected
      const tooHigh = await ctx.appDb.transaction((tx) =>
        applyStock(tx, {
          unitId: unitA.id,
          productId: prod.id,
          newOnHand: 100_001,
          reason: "MANUAL_EDIT",
          actorId: admin.id,
        }),
      );
      expect(isErr(tooHigh) && tooHigh.error.code === "VALIDATION_ERROR").toBe(
        true,
      );

      const neg = await ctx.appDb.transaction((tx) =>
        applyStock(tx, {
          unitId: unitA.id,
          productId: prod.id,
          newOnHand: -1,
          reason: "MANUAL_EDIT",
          actorId: admin.id,
        }),
      );
      expect(isErr(neg) && neg.error.code === "NEGATIVE_STOCK").toBe(true);

      // Start with on_hand = 5 and reserve 3
      const t0 = new Date("2026-12-03T18:00:00.000Z");
      await setUnitProductStock(
        admin,
        { unitId: unitA.id, productId: prod.id, newOnHand: 5, expectedVersion: 0 },
        { db: ctx.appDb },
      );

      const orderId = randomUUID();
      const reserved = await ctx.appDb.transaction((tx) =>
        reserve(tx, {
          unitId: unitA.id,
          referenceType: "order",
          referenceId: orderId,
          lines: [{ productId: prod.id, qty: 3 }],
          expiresAt: new Date(t0.getTime() + 30 * 60_000),
          now: t0,
        }),
      );
      expect(isOk(reserved)).toBe(true);

      // AC-15: Physical count sets on_hand = 1 while 3 are reserved -> succeeds with warning
      const lowered = await ctx.appDb.transaction((tx) =>
        applyStock(tx, {
          unitId: unitA.id,
          productId: prod.id,
          newOnHand: 1,
          reason: "MANUAL_EDIT",
          actorId: admin.id,
          now: t0,
        }),
      );
      expect(isOk(lowered)).toBe(true);
      if (isOk(lowered)) {
        expect(lowered.value.after).toBe(1);
        expect(lowered.value.warnings).toEqual([
          { code: "reserved_exceeds_on_hand", reservedQty: 3 },
        ]);
      }

      // AC-14: Commit reservation of 3 when on_hand = 1 -> clamps to 0, delta = -1, note = 'shortfall:2'
      const committed = await ctx.appDb.transaction((tx) =>
        commitReservation(tx, {
          referenceType: "order",
          referenceId: orderId,
          actorId: admin.id,
          now: new Date(t0.getTime() + 1_000),
        }),
      );
      expect(isOk(committed)).toBe(true);
      if (isOk(committed)) {
        expect(committed.value.applied[0]?.before).toBe(1);
        expect(committed.value.applied[0]?.after).toBe(0);
        expect(committed.value.applied[0]?.delta).toBe(-1);
        expect(committed.value.shortfall).toEqual([
          { productId: prod.id, missing: 2 },
        ]);
      }

      const moves = await listMovements(
        admin,
        { productId: prod.id, unitId: unitA.id },
        { db: ctx.appDb },
      );
      expect(isOk(moves)).toBe(true);
      if (isOk(moves)) {
        const picked = moves.value.find((m) => m.reason === "ORDER_PICKED");
        expect(picked).toBeDefined();
        expect(picked?.note).toBe("shortfall:2");
      }
    });
  },
);
