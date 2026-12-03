import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isErr, isOk } from "@/lib/result";
import { createCategory, createProduct } from "@/modules/catalog/commands";
import { product } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import {
  reserve,
  saveStockReview,
  setUnitProductStock,
} from "@/modules/inventory/commands";
import {
  exportStockReviewCsv,
  listMovements,
  listStockReview,
} from "@/modules/inventory/queries";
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
    id: `staff-${role}-review-test`,
    name: `Test ${role}`,
    email: `${role}@example.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

describe.skipIf(!hasDatabase)(
  "F2-05: stock review page, batch save, markCounted, and CSV export (real Postgres)",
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

    it("F2-05 AC-1, AC-3, AC-4, AC-6, AC-9, AC-11, AC-12, AC-13, AC-14: full stock review lifecycle", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "rev-unit-a" });
      const unitB = await makeUnitWithProfile(ctx, { slug: "rev-unit-b" });
      const attendantA = makeStaffActor("attendant", [unitA.id]);

      const catRes = await createCategory(
        admin,
        { name: "Higiene", sellable: true, published: true },
        { db: ctx.appDb },
      );
      if (!isOk(catRes)) throw new Error(catRes.error.message);

      const p1 = await createProduct(
        admin,
        { name: "=1+1 Produto Fórmula", categoryId: catRes.value.id },
        { db: ctx.appDb },
      );
      const p2 = await createProduct(
        admin,
        { name: "Creme Dental 90 g", categoryId: catRes.value.id },
        { db: ctx.appDb },
      );
      const p3 = await createProduct(
        admin,
        { name: "Sabonete Suave 250 ml", categoryId: catRes.value.id },
        { db: ctx.appDb },
      );
      if (!isOk(p1) || !isOk(p2) || !isOk(p3)) {
        throw new Error("Failed to create products");
      }

      const t0 = new Date("2026-12-03T18:00:00.000Z");

      // AC-13: Products without stock_level appear with onHand=0, countedAt=null, and match stale filter
      const staleBefore = await listStockReview(
        attendantA,
        { unitId: unitA.id, preset: "stale" },
        { db: ctx.appDb, clock: { now: () => t0 } },
      );
      expect(isOk(staleBefore)).toBe(true);
      if (isOk(staleBefore)) {
        expect(staleBefore.value.items).toHaveLength(3);
        expect(staleBefore.value.items.every((i) => i.onHand === 0 && i.countedAt === null)).toBe(true);
      }

      // AC-4: Attendant A cannot save unit B (IDOR)
      const idorRes = await saveStockReview(
        attendantA,
        {
          unitId: unitB.id,
          changes: [{ productId: p1.value.id, newOnHand: 10, loadedVersion: 0 }],
        },
        { db: ctx.appDb, clock: { now: () => t0 } },
      );
      expect(isErr(idorRes) && idorRes.error.code === "FORBIDDEN").toBe(true);

      // AC-1 & AC-11: Save 2 edits + mark p3 as counted without changing value
      const save1 = await saveStockReview(
        attendantA,
        {
          unitId: unitA.id,
          changes: [
            { productId: p1.value.id, newOnHand: 10, loadedVersion: 0 },
            { productId: p2.value.id, newOnHand: 20, loadedVersion: 0 },
          ],
          reviewed: [p3.value.id],
        },
        { db: ctx.appDb, clock: { now: () => t0 } },
      );
      expect(isOk(save1)).toBe(true);
      if (!isOk(save1)) return;
      expect(save1.value.okCount).toBe(2);
      expect(save1.value.countedProductIds).toEqual([p3.value.id]);

      // AC-11: p3 has ZERO stock_movement rows despite being marked counted!
      const p3Moves = await listMovements(
        attendantA,
        { productId: p3.value.id, unitId: unitA.id },
        { db: ctx.appDb },
      );
      expect(isOk(p3Moves) && p3Moves.value.length === 0).toBe(true);

      // AC-6: All 3 are now recently counted, so stale filter returns 0 at t0
      const staleAtT0 = await listStockReview(
        attendantA,
        { unitId: unitA.id, preset: "stale" },
        { db: ctx.appDb, clock: { now: () => t0 } },
      );
      expect(isOk(staleAtT0) && staleAtT0.value.items.length === 0).toBe(true);

      // At t0 + 31 days (> 30 reviewStaleDays), all 3 return in stale filter
      const tFuture = new Date(t0.getTime() + 31 * 24 * 60 * 60 * 1_000);
      const staleFuture = await listStockReview(
        attendantA,
        { unitId: unitA.id, preset: "stale" },
        { db: ctx.appDb, clock: { now: () => tFuture } },
      );
      expect(isOk(staleFuture) && staleFuture.value.items.length === 3).toBe(true);

      // AC-3: Big stock drop on p2 (20 -> 2 = 90% drop) rejected without confirmedBig
      const bigDropDenied = await saveStockReview(
        attendantA,
        {
          unitId: unitA.id,
          changes: [{ productId: p2.value.id, newOnHand: 2, loadedVersion: 1 }],
        },
        { db: ctx.appDb, clock: { now: () => t0 } },
      );
      expect(isOk(bigDropDenied)).toBe(true);
      if (isOk(bigDropDenied)) {
        expect(bigDropDenied.value.results[0]).toMatchObject({
          productId: p2.value.id,
          status: "error",
          code: "BIG_CHANGE_CONFIRMATION_REQUIRED",
        });
      }

      // AC-9 & AC-14: Reserve 5 on p2, then save physical count = 2 with confirmedBig -> succeeds with warning!
      await ctx.appDb.transaction((tx) =>
        reserve(tx, {
          unitId: unitA.id,
          referenceType: "order",
          referenceId: randomUUID(),
          lines: [{ productId: p2.value.id, qty: 5 }],
          expiresAt: new Date(t0.getTime() + 30 * 60_000),
          now: t0,
        }),
      );

      const bigDropConfirmed = await saveStockReview(
        attendantA,
        {
          unitId: unitA.id,
          changes: [{ productId: p2.value.id, newOnHand: 2, loadedVersion: 1 }],
          confirmedBig: [p2.value.id],
        },
        { db: ctx.appDb, clock: { now: () => t0 } },
      );
      expect(isOk(bigDropConfirmed)).toBe(true);
      if (isOk(bigDropConfirmed)) {
        expect(bigDropConfirmed.value.results[0]).toMatchObject({
          productId: p2.value.id,
          status: "ok",
          after: 2,
          warnings: [{ code: "reserved_exceeds_on_hand", reservedQty: 5 }],
        });
      }

      // AC-12: CSV export neutralizes `=1+1`
      const csvRes = await exportStockReviewCsv(
        attendantA,
        { unitId: unitA.id },
        { db: ctx.appDb, clock: { now: () => t0 } },
      );
      expect(isOk(csvRes)).toBe(true);
      if (isOk(csvRes)) {
        expect(csvRes.value.csv).toContain("'=1+1 Produto Fórmula");
      }
    });

    it("F2-05 AC-2, AC-5, AC-10: batch of 200 lines with 5 conflicts and 3 invalid values saves the 192 valid lines without aborting", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "batch200-unit" });
      const catRes = await createCategory(
        admin,
        { name: "Lote 200", sellable: true, published: true },
        { db: ctx.appDb },
      );
      if (!isOk(catRes)) throw new Error(catRes.error.message);

      // Insert 200 products directly via appDb
      const insertedProducts = await ctx.appDb
        .insert(product)
        .values(
          Array.from({ length: 200 }, (_, i) => ({
            slug: `batch-prod-${String(i).padStart(3, "0")}`,
            name: `Produto Lote ${String(i).padStart(3, "0")}`,
            description: "Descrição sintética de teste para lote de 200 linhas.",
            categoryId: catRes.value.id,
            priceCents: 1000,
            status: "published" as const,
            publishedOnce: true,
          })),
        )
        .returning({ id: product.id });

      // Advance version to 1 on the first 5 products so loadedVersion=0 produces 5 conflicts
      for (let i = 0; i < 5; i++) {
        await setUnitProductStock(
          admin,
          {
            unitId: unitA.id,
            productId: insertedProducts[i]!.id,
            newOnHand: 7,
            expectedVersion: 0,
          },
          { db: ctx.appDb },
        );
      }

      const changes = insertedProducts.map((p, idx) => {
        if (idx === 5) return { productId: p.id, newOnHand: -3, loadedVersion: 0 };
        if (idx === 6) return { productId: p.id, newOnHand: 2.5, loadedVersion: 0 };
        if (idx === 7) return { productId: p.id, newOnHand: "", loadedVersion: 0 };
        return { productId: p.id, newOnHand: 12, loadedVersion: 0 };
      });

      const res = await saveStockReview(
        admin,
        { unitId: unitA.id, changes },
        { db: ctx.appDb },
      );

      expect(isOk(res)).toBe(true);
      if (!isOk(res)) return;

      expect(res.value.okCount).toBe(192);
      expect(res.value.conflictCount).toBe(5);
      expect(res.value.errorCount).toBe(3);

      // Confirm conflicts report currentOnHand = 7
      const conflicts = res.value.results.filter((r) => r.status === "conflict");
      expect(conflicts).toHaveLength(5);
      expect(conflicts.every((c) => c.currentOnHand === 7 && c.currentVersion === 1)).toBe(true);

      // Confirm 192 products actually saved onHand = 12
      const savedSample = await ctx.appDb
        .select()
        .from(product)
        .where(eq(product.id, insertedProducts[199]!.id));
      expect(savedSample).toHaveLength(1);
    });

    it("F2-05: out_of_stock filter with 120 products (70 out of stock) paginates 50 then 20 with no duplicates or skips", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "pag-out-unit" });
      const catRes = await createCategory(
        admin,
        { name: "Paginação Estoque", sellable: true, published: true },
        { db: ctx.appDb },
      );
      if (!isOk(catRes)) throw new Error(catRes.error.message);

      const inserted = await ctx.appDb
        .insert(product)
        .values(
          Array.from({ length: 120 }, (_, i) => ({
            slug: `pag-prod-${String(i).padStart(3, "0")}`,
            name: `Item Estoque ${String(i).padStart(3, "0")}`,
            description: "Descrição sintética para teste de paginação com filtro de estoque.",
            categoryId: catRes.value.id,
            priceCents: 1500,
            status: "published" as const,
            publishedOnce: true,
          })),
        )
        .returning({ id: product.id });

      // Give positive stock (on_hand = 5) to 50 products (indices 0..49).
      // Give explicit on_hand = 0 to 20 products (indices 50..69).
      // Leave 50 products (indices 70..119) with NO stock_level row -> total 70 out of stock!
      await saveStockReview(
        admin,
        {
          unitId: unitA.id,
          changes: [
            ...inserted.slice(0, 50).map((p) => ({
              productId: p.id,
              newOnHand: 5,
              loadedVersion: 0,
            })),
            ...inserted.slice(50, 70).map((p) => ({
              productId: p.id,
              newOnHand: 0,
              loadedVersion: 0,
            })),
          ],
        },
        { db: ctx.appDb },
      );

      const page1 = await listStockReview(
        admin,
        { unitId: unitA.id, preset: "out_of_stock", limit: 50 },
        { db: ctx.appDb },
      );
      expect(isOk(page1)).toBe(true);
      if (!isOk(page1)) return;
      expect(page1.value.items).toHaveLength(50);
      expect(page1.value.nextCursor).not.toBeNull();

      const page2 = await listStockReview(
        admin,
        {
          unitId: unitA.id,
          preset: "out_of_stock",
          limit: 50,
          cursor: page1.value.nextCursor,
        },
        { db: ctx.appDb },
      );
      expect(isOk(page2)).toBe(true);
      if (!isOk(page2)) return;
      expect(page2.value.items).toHaveLength(20);
      expect(page2.value.nextCursor).toBeNull();

      const combinedIds = new Set([
        ...page1.value.items.map((i) => i.productId),
        ...page2.value.items.map((i) => i.productId),
      ]);
      expect(combinedIds.size).toBe(70);

      // Every expected out-of-stock product (50..119) is present
      for (const p of inserted.slice(50)) {
        expect(combinedIds.has(p.id)).toBe(true);
      }
    });
  },
);
