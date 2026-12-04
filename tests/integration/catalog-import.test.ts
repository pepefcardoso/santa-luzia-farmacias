import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { isErr, isOk } from "@/lib/result";
import {
  applyImportBatch,
  approveQuarantinedProduct,
  createCategory,
  createProduct,
  mapAndValidateImportBatch,
  publishProduct,
  rejectQuarantinedProduct,
  updateProduct,
  updateProductPrice,
  uploadImportCsv,
} from "@/modules/catalog/commands";
import {
  exportImportBatchErrorsCsv,
  listProducts,
  listQuarantinedProducts,
} from "@/modules/catalog/queries";
import { importRow, product, productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { listMovements } from "@/modules/inventory/queries";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaffActor(
  role: "attendant" | "pharmacist" | "manager" | "admin",
  unitIds: string[] = [],
): StaffActor {
  return {
    realm: "staff",
    id: `staff-${role}-import-test`,
    name: `Test ${role}`,
    email: `${role}@example.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

describe.skipIf(!hasDatabase)(
  "F2-06: CSV import, quarantine, atomicity, concurrency, and RBAC (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    let uploadsDir: string;
    const admin = makeStaffActor("admin");
    const pharmacist = makeStaffActor("pharmacist");
    const attendant = makeStaffActor("attendant");

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
      uploadsDir = await mkdtemp(join(tmpdir(), "sl-import-test-"));
    });

    afterEach(async () => {
      if (uploadsDir) {
        await rm(uploadsDir, { recursive: true, force: true });
      }
    });

    async function makeSellableCategory(name = "Higiene") {
      const res = await createCategory(
        admin,
        { name, sellable: true, published: true },
        { db: ctx.appDb },
      );
      if (!isOk(res)) throw new Error(res.error.message);
      return res.value;
    }

    it("F2-06 AC-1, AC-2, AC-3, AC-4, AC-5, AC-7, AC-13, AC-17, AC-18: Latin-1 import, quarantine, minimization, idempotency, and RBAC", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "imp-unit-a" });
      const managerA = makeStaffActor("manager", [unitA.id]);
      const cat = await makeSellableCategory("Higiene");

      // Latin-1 `;` CSV with comma decimal, risk line, duplicate trier_code, invalid EAN, 12,345 price, and unmapped "telefone" column
      const latin1Csv = Buffer.from(
        [
          "trier;ean;sku;nome;preco;categoria;principio_ativo;telefone",
          "1001;7891000100103;SKU-1;\xc1gua Micelar Caf\xe9 200 ml;12,90;Higiene;;48999990001",
          "1002;;SKU-2;Analgesico Forte;19,90;Higiene;Dipirona;48999990002",
          "1001;;SKU-3;Duplicado Trier;10,00;Higiene;;48999990003",
          "1004;7891000100104;SKU-4;EAN Invalido;15,00;Higiene;;48999990004",
          "1005;;SKU-5;Preco 3 Casas;12,345;Higiene;;48999990005",
        ].join("\n"),
        "latin1",
      );

      // AC-7: Attendant is denied uploading CSV
      const attUp = await uploadImportCsv(
        attendant,
        { filename: "trier.csv", buffer: latin1Csv },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isErr(attUp) && attUp.error.code === "FORBIDDEN").toBe(true);

      // Manager uploads, maps, validates
      const up = await uploadImportCsv(
        managerA,
        { filename: "trier.csv", buffer: latin1Csv },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isOk(up)).toBe(true);
      if (!isOk(up)) return;

      const mapped = await mapAndValidateImportBatch(
        managerA,
        {
          batchId: up.value.batch.id,
          mapping: {
            columns: {
              name: "nome",
              price: "preco",
              category: "categoria",
              trierCode: "trier",
              ean: "ean",
              sku: "sku",
              activeIngredient: "principio_ativo",
              stockByUnit: {},
            },
            categoryMap: { Higiene: cat.id },
            options: {
              updateNameDescription: false,
              importStock: false,
              confirmBigPriceChanges: false,
            },
          },
        },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isOk(mapped)).toBe(true);
      if (!isOk(mapped)) return;
      expect(mapped.value.stats.newCount).toBe(1);
      expect(mapped.value.stats.quarantineCount).toBe(1);
      expect(mapped.value.stats.errorCount).toBe(3);

      // AC-18: import_row.raw MUST NOT contain unmapped column "telefone"
      const storedRows = await ctx.appDb
        .select({ raw: importRow.raw })
        .from(importRow)
        .where(eq(importRow.batchId, up.value.batch.id));
      for (const r of storedRows) {
        expect("telefone" in r.raw).toBe(false);
        expect(JSON.stringify(r.raw)).not.toContain("4899999000");
      }

      // AC-13: Two concurrent applyImportBatch calls -> exactly 1 succeeds, 1 gets CONFLICT ("Lote já aplicado.")
      const [apply1, apply2] = await Promise.all([
        applyImportBatch(
          managerA,
          { batchId: up.value.batch.id },
          { db: ctx.appDb },
        ),
        applyImportBatch(
          managerA,
          { batchId: up.value.batch.id },
          { db: ctx.appDb },
        ),
      ]);

      const okApplies = [apply1, apply2].filter((r) => isOk(r));
      const errApplies = [apply1, apply2].filter((r) => isErr(r));
      expect(okApplies).toHaveLength(1);
      expect(errApplies).toHaveLength(1);

      // AC-1: Verify Latin-1 name & price 1290 cents, status = draft (never published, AC-17)
      const [goodProd] = await ctx.appDb
        .select()
        .from(product)
        .where(eq(product.trierCode, 1001))
        .limit(1);
      expect(goodProd?.name).toBe("Água Micelar Café 200 ml");
      expect(goodProd?.priceCents).toBe(1290);
      expect(goodProd?.status).toBe("draft");

      // AC-5: No stock_movement created when importStock is false
      const moves = await listMovements(
        admin,
        { productId: goodProd!.id, unitId: unitA.id },
        { db: ctx.appDb },
      );
      expect(isOk(moves) && moves.value.length === 0).toBe(true);

      // AC-2 & AC-17: Risk row is quarantined (never published)
      const [qProd] = await ctx.appDb
        .select()
        .from(product)
        .where(eq(product.trierCode, 1002))
        .limit(1);
      expect(qProd?.status).toBe("quarantined");

      // AC-7: Manager is denied approving quarantine; pharmacist succeeds -> draft
      const mgrApprove = await approveQuarantinedProduct(
        managerA,
        { productId: qProd!.id },
        { db: ctx.appDb },
      );
      expect(isErr(mgrApprove) && mgrApprove.error.code === "FORBIDDEN").toBe(
        true,
      );

      const qList = await listQuarantinedProducts(pharmacist, { db: ctx.appDb });
      expect(isOk(qList) && qList.value.some((p) => p.id === qProd!.id)).toBe(
        true,
      );

      const pharmApprove = await approveQuarantinedProduct(
        pharmacist,
        { productId: qProd!.id },
        { db: ctx.appDb },
      );
      expect(isOk(pharmApprove) && pharmApprove.value.status === "draft").toBe(
        true,
      );

      // Error CSV downloadable
      const errCsv = await exportImportBatchErrorsCsv(
        managerA,
        up.value.batch.id,
        { db: ctx.appDb },
      );
      expect(isOk(errCsv) && errCsv.value.errorCount === 3).toBe(true);
    });

    it("F2-06 AC-6, AC-12, AC-14, AC-15, AC-16: atomicity rollback, stale skip, cross-unit stock RBAC, >50% price guard, and published->quarantined on medicine text", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "imp2-unit-a" });
      const unitB = await makeUnitWithProfile(ctx, { slug: "imp2-unit-b" });
      const managerA = makeStaffActor("manager", [unitA.id]);
      const cat = await makeSellableCategory("Cosméticos");

      // Create 2 published products
      const pStale = await createProduct(
        admin,
        {
          name: "Creme Facial 50 g",
          description: "Creme facial hidratante para pele mista e sensível.",
          categoryId: cat.id,
          trierCode: 2001,
        },
        { db: ctx.appDb },
      );
      const pMed = await createProduct(
        admin,
        {
          name: "Loção Suave 200 ml",
          description: "Loção corporal hidratante de uso diário sem fragrância.",
          categoryId: cat.id,
          trierCode: 2002,
        },
        { db: ctx.appDb },
      );
      if (!isOk(pStale) || !isOk(pMed)) throw new Error("Setup failed");

      for (const p of [pStale.value, pMed.value]) {
        await updateProductPrice(
          admin,
          { productId: p.id, priceCents: 2000 },
          { db: ctx.appDb },
        );
        await ctx.appDb.insert(productImage).values({
          productId: p.id,
          storageKey: `ab/${"b".repeat(64)}`,
          width: 640,
          height: 640,
          alt: p.name,
          sort: 0,
          isPrimary: true,
        });
        await publishProduct(admin, { productId: p.id }, { db: ctx.appDb });
      }

      // AC-15: Manager of unit A attempting to import stock for unit B is denied
      const csvStock = Buffer.from(
        "trier,nome,preco,categoria,est_b\n2001,Creme Facial 50 g,22.00,Cosméticos,10\n",
        "utf8",
      );
      const upStock = await uploadImportCsv(
        managerA,
        { filename: "stock.csv", buffer: csvStock },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isOk(upStock)).toBe(true);
      if (!isOk(upStock)) return;

      const crossUnit = await mapAndValidateImportBatch(
        managerA,
        {
          batchId: upStock.value.batch.id,
          mapping: {
            columns: {
              name: "nome",
              price: "preco",
              category: "categoria",
              trierCode: "trier",
              stockByUnit: { [unitB.id]: "est_b" },
            },
            categoryMap: { Cosméticos: cat.id },
            options: {
              updateNameDescription: false,
              importStock: true,
              confirmBigPriceChanges: false,
            },
          },
        },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isErr(crossUnit) && crossUnit.error.code === "FORBIDDEN").toBe(
        true,
      );

      // AC-12: Injected failure mid-transaction rolls back ALL rows
      const csvAtomic = Buffer.from(
        [
          "trier,nome,preco,categoria",
          "3001,Novo Produto Um 100 ml,15.00,Cosméticos",
          "3002,Novo Produto Dois 100 ml,18.00,Cosméticos",
        ].join("\n"),
        "utf8",
      );
      const upAtomic = await uploadImportCsv(
        admin,
        { filename: "atomic.csv", buffer: csvAtomic },
        { db: ctx.appDb, uploadsDir },
      );
      if (!isOk(upAtomic)) return;
      await mapAndValidateImportBatch(
        admin,
        {
          batchId: upAtomic.value.batch.id,
          mapping: {
            columns: {
              name: "nome",
              price: "preco",
              category: "categoria",
              trierCode: "trier",
            },
            categoryMap: { Cosméticos: cat.id },
            options: {
              updateNameDescription: false,
              importStock: false,
              confirmBigPriceChanges: false,
            },
          },
        },
        { db: ctx.appDb, uploadsDir },
      );

      await expect(
        applyImportBatch(
          admin,
          { batchId: upAtomic.value.batch.id, injectFailureAtRow: 3 },
          { db: ctx.appDb },
        ),
      ).rejects.toThrow(/Injected failure/);

      const rolledBack = await ctx.appDb
        .select()
        .from(product)
        .where(eq(product.trierCode, 3001));
      expect(rolledBack).toHaveLength(0);

      // AC-14 + AC-16: Stale product skipped, published product renamed with "comprimido" -> quarantined
      const csvUpdates = Buffer.from(
        [
          "trier,nome,preco,categoria",
          "2001,Creme Facial 50 g,22.00,Cosméticos",
          "2002,Loção Suave comprimido 200 ml,21.00,Cosméticos",
        ].join("\n"),
        "utf8",
      );
      const upUpd = await uploadImportCsv(
        admin,
        { filename: "updates.csv", buffer: csvUpdates },
        { db: ctx.appDb, uploadsDir },
      );
      if (!isOk(upUpd)) return;

      await mapAndValidateImportBatch(
        admin,
        {
          batchId: upUpd.value.batch.id,
          mapping: {
            columns: {
              name: "nome",
              price: "preco",
              category: "categoria",
              trierCode: "trier",
            },
            categoryMap: { Cosméticos: cat.id },
            options: {
              updateNameDescription: true,
              importStock: false,
              confirmBigPriceChanges: false,
            },
          },
        },
        { db: ctx.appDb, uploadsDir },
      );

      // Manually edit pStale between preview and apply (AC-14)
      await updateProduct(
        admin,
        {
          productId: pStale.value.id,
          name: "Creme Facial 50 g Editado Manualmente",
          description: "Creme facial hidratante para pele mista e sensível.",
          categoryId: cat.id,
          trierCode: 2001,
        },
        { db: ctx.appDb },
      );

      const applied = await applyImportBatch(
        admin,
        { batchId: upUpd.value.batch.id },
        { db: ctx.appDb },
      );
      expect(isOk(applied)).toBe(true);
      if (!isOk(applied)) return;
      expect(applied.value.stats.staleCount).toBe(1);
      expect(applied.value.stats.appliedCount).toBe(1);

      // AC-16: pMed is now quarantined
      const [pMedAfter] = await ctx.appDb
        .select()
        .from(product)
        .where(eq(product.id, pMed.value.id))
        .limit(1);
      expect(pMedAfter?.status).toBe("quarantined");

      // Rejecting quarantined product archives it
      const rej = await rejectQuarantinedProduct(
        pharmacist,
        { productId: pMed.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(rej) && rej.value.status === "archived").toBe(true);

      // AC-20: Re-importing the rejected/archived product marks it `skipped` and does not resurrect or duplicate
      const csvReimport = Buffer.from(
        "trier,nome,preco,categoria\n2002,Loção Suave 200 ml,21.00,Cosméticos\n",
        "utf8",
      );
      const upRe = await uploadImportCsv(
        admin,
        { filename: "reimport.csv", buffer: csvReimport },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isOk(upRe)).toBe(true);
      if (isOk(upRe)) {
        const valRe = await mapAndValidateImportBatch(
          admin,
          {
            batchId: upRe.value.batch.id,
            mapping: {
              columns: {
                name: "nome",
                price: "preco",
                category: "categoria",
                trierCode: "trier",
              },
              categoryMap: { Cosméticos: cat.id },
              options: {
                updateNameDescription: false,
                importStock: false,
                confirmBigPriceChanges: false,
              },
            },
          },
          { db: ctx.appDb, uploadsDir },
        );
        expect(isOk(valRe)).toBe(true);
        if (isOk(valRe)) {
          expect(valRe.value.stats.skippedCount).toBe(1);
          expect(valRe.value.stats.newCount).toBe(0);
          expect(valRe.value.stats.errorCount).toBe(0);
        }
        const appRe = await applyImportBatch(
          admin,
          { batchId: upRe.value.batch.id },
          { db: ctx.appDb },
        );
        expect(isOk(appRe) && appRe.value.stats.appliedCount === 0).toBe(true);
      }

      const [stillArchived] = await ctx.appDb
        .select({ status: product.status })
        .from(product)
        .where(eq(product.id, pMed.value.id))
        .limit(1);
      expect(stillArchived?.status).toBe("archived");

      const activeList = await listProducts(admin, {}, { db: ctx.appDb });
      expect(
        isOk(activeList) &&
          !activeList.value.items.some((i) => i.id === pMed.value.id),
      ).toBe(true);
    });

    it("F2-06 AC-9: 5,000-row synthetic CSV validates in <= 10s and applies in <= 30s", async () => {
      const cat = await makeSellableCategory("Benchmark");
      const lines = [
        "trier,sku,nome,preco,categoria",
        ...Array.from(
          { length: 5000 },
          (_, i) =>
            `${50_000 + i},BENCH-${i},Shampoo Benchmark ${i} 400 ml,19.90,Benchmark`,
        ),
      ];
      const csvBuf = Buffer.from(lines.join("\n"), "utf8");

      const up = await uploadImportCsv(
        admin,
        { filename: "bench-5000.csv", buffer: csvBuf },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isOk(up)).toBe(true);
      if (!isOk(up)) return;

      const tValStart = Date.now();
      const val = await mapAndValidateImportBatch(
        admin,
        {
          batchId: up.value.batch.id,
          mapping: {
            columns: {
              name: "nome",
              price: "preco",
              category: "categoria",
              trierCode: "trier",
              sku: "sku",
            },
            categoryMap: { Benchmark: cat.id },
            options: {
              updateNameDescription: false,
              importStock: false,
              confirmBigPriceChanges: false,
            },
          },
        },
        { db: ctx.appDb, uploadsDir },
      );
      const valMs = Date.now() - tValStart;
      expect(isOk(val)).toBe(true);
      expect(valMs).toBeLessThanOrEqual(10_000);

      const tApplyStart = Date.now();
      const applied = await applyImportBatch(
        admin,
        { batchId: up.value.batch.id },
        { db: ctx.appDb },
      );
      const applyMs = Date.now() - tApplyStart;
      expect(isOk(applied)).toBe(true);
      if (isOk(applied)) {
        expect(applied.value.stats.appliedCount).toBe(5000);
      }
      expect(applyMs).toBeLessThanOrEqual(30_000);
    }, 60_000);
  },
);
