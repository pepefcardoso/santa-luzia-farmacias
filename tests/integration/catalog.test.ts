import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog } from "@/lib/db/schema";
import { isErr, isOk } from "@/lib/result";
import {
  archiveProduct,
  createBrand,
  createCategory,
  createProduct,
  publishProduct,
  unarchiveProduct,
  updateProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { listProducts } from "@/modules/catalog/queries";
import { product, productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaffActor(
  role: "attendant" | "pharmacist" | "manager" | "admin",
): StaffActor {
  return {
    realm: "staff",
    id: `staff-${role}-catalog-test`,
    name: `Test ${role}`,
    email: `${role}@example.test`,
    role,
    unitIds: [],
    isAdmin: role === "admin",
  };
}

describe.skipIf(!hasDatabase)(
  "F2-02: catalog domain, publishing rules, search, and RBAC (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    const admin = makeStaffActor("admin");
    const manager = makeStaffActor("manager");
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
    });

    async function attachDummyImage(productId: string) {
      await ctx.appDb.insert(productImage).values({
        productId,
        storageKey: `ab/${"a".repeat(64)}`,
        width: 640,
        height: 640,
        alt: "Imagem sintética de teste",
        sort: 0,
        isPrimary: true,
      });
    }

    async function makeSellableCategory(requiresReview = false) {
      const res = await createCategory(
        admin,
        {
          name: requiresReview ? "Dermocosméticos" : "Higiene Pessoal",
          sellable: true,
          requiresReview,
          published: true,
        },
        { db: ctx.appDb },
      );
      if (!isOk(res)) throw new Error(res.error.message);
      return res.value;
    }

    it("F2-02 AC-1: rejects publishing in a non-sellable category with a clear message", async () => {
      const catRes = await createCategory(
        admin,
        {
          name: "Categoria Restrita",
          sellable: false,
          published: true,
        },
        { db: ctx.appDb },
      );
      expect(isOk(catRes)).toBe(true);
      if (!isOk(catRes)) return;

      const prodRes = await createProduct(
        pharmacist,
        {
          name: "Sabonete Líquido 250 ml",
          description:
            "Sabonete líquido suave para higiene diária da pele sensível.",
          categoryId: catRes.value.id,
        },
        { db: ctx.appDb },
      );
      expect(isOk(prodRes)).toBe(true);
      if (!isOk(prodRes)) return;

      await updateProductPrice(
        manager,
        { productId: prodRes.value.id, priceCents: 1990 },
        { db: ctx.appDb },
      );
      await attachDummyImage(prodRes.value.id);

      const pubRes = await publishProduct(
        admin,
        { productId: prodRes.value.id },
        { db: ctx.appDb },
      );
      expect(isErr(pubRes)).toBe(true);
      if (isErr(pubRes)) {
        expect(pubRes.error.code).toBe("PUBLISH_BLOCKED");
        expect(pubRes.error.message).toContain("não está marcada como vendável");
      }
    });

    it("F2-02 AC-2: text 'Xarope para tosse 120 mg' requires pharmacist/admin; manager is denied", async () => {
      const cat = await makeSellableCategory(false);
      const created = await createProduct(
        manager,
        {
          name: "Xarope para tosse 120 mg",
          description:
            "Frasco de xarope para tosse 120 mg com sabor mel e limão 150 ml.",
          categoryId: cat.id,
        },
        { db: ctx.appDb },
      );
      expect(isOk(created)).toBe(true);
      if (!isOk(created)) return;

      await updateProductPrice(
        manager,
        { productId: created.value.id, priceCents: 2590 },
        { db: ctx.appDb },
      );
      await attachDummyImage(created.value.id);

      // Manager is denied because scanText triggers review requirement
      const mgrPub = await publishProduct(
        manager,
        { productId: created.value.id },
        { db: ctx.appDb },
      );
      expect(isErr(mgrPub)).toBe(true);
      if (isErr(mgrPub)) {
        expect(mgrPub.error.code).toBe("FORBIDDEN");
      }

      // Pharmacist is allowed to publish review-required items
      const pharmPub = await publishProduct(
        pharmacist,
        { productId: created.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(pharmPub)).toBe(true);
      if (isOk(pharmPub)) {
        expect(pharmPub.value.status).toBe("published");
        expect(pharmPub.value.reviewedBy).toBe(pharmacist.id);
      }
    });

    it("F2-02 AC-4 & AC-5: preserves EAN leading zeros and rejects duplicate ean/sku/trierCode via partial unique indexes", async () => {
      const cat = await makeSellableCategory(false);

      const first = await createProduct(
        pharmacist,
        {
          name: "Shampoo Neutro 400 ml",
          description:
            "Shampoo suave de uso diário para todos os tipos de cabelo.",
          categoryId: cat.id,
          ean: "012345678905",
          sku: "SHP-001",
          trierCode: 102030,
        },
        { db: ctx.appDb },
      );
      expect(isOk(first)).toBe(true);
      if (!isOk(first)) return;
      expect(first.value.ean).toBe("012345678905");

      // Duplicate EAN
      const dupEan = await createProduct(
        pharmacist,
        {
          name: "Outro Shampoo 400 ml",
          categoryId: cat.id,
          ean: "012345678905",
        },
        { db: ctx.appDb },
      );
      expect(isErr(dupEan) && dupEan.error.code === "CONFLICT").toBe(true);

      // Duplicate SKU
      const dupSku = await createProduct(
        pharmacist,
        {
          name: "Outro Condicionador",
          categoryId: cat.id,
          sku: "SHP-001",
        },
        { db: ctx.appDb },
      );
      expect(isErr(dupSku) && dupSku.error.code === "CONFLICT").toBe(true);

      // Duplicate Trier code
      const dupTrier = await createProduct(
        pharmacist,
        {
          name: "Outro Creme",
          categoryId: cat.id,
          trierCode: 102030,
        },
        { db: ctx.appDb },
      );
      expect(isErr(dupTrier) && dupTrier.error.code === "CONFLICT").toBe(true);

      // Multiple products with null ean/sku/trierCode are allowed
      const null1 = await createProduct(
        pharmacist,
        { name: "Escova Dental Macia", categoryId: cat.id },
        { db: ctx.appDb },
      );
      const null2 = await createProduct(
        pharmacist,
        { name: "Fio Dental 50 m", categoryId: cat.id },
        { db: ctx.appDb },
      );
      expect(isOk(null1)).toBe(true);
      expect(isOk(null2)).toBe(true);
    });

    it("F2-02 AC-7 & AC-10: price update records audit_log (attendant/pharmacist denied) and pharmacist sending priceCents in updateProduct is rejected", async () => {
      const cat = await makeSellableCategory(false);
      const created = await createProduct(
        pharmacist,
        {
          name: "Creme Hidratante 200 g",
          description:
            "Creme hidratante corporal para pele seca com rápida absorção.",
          categoryId: cat.id,
        },
        { db: ctx.appDb },
      );
      expect(isOk(created)).toBe(true);
      if (!isOk(created)) return;
      expect(created.value.priceCents).toBe(0);

      // AC-10: Pharmacist attempting to send priceCents in updateProduct is rejected by .strict()
      const strictReject = await updateProduct(
        pharmacist,
        {
          productId: created.value.id,
          name: "Creme Hidratante 200 g",
          description:
            "Creme hidratante corporal para pele seca com rápida absorção.",
          categoryId: cat.id,
          priceCents: 3990,
        } as unknown as Parameters<typeof updateProduct>[1],
        { db: ctx.appDb },
      );
      expect(isErr(strictReject)).toBe(true);
      if (isErr(strictReject)) {
        expect(strictReject.error.code).toBe("VALIDATION_ERROR");
      }

      // AC-7: Attendant and pharmacist denied on updateProductPrice
      const attPrice = await updateProductPrice(
        attendant,
        { productId: created.value.id, priceCents: 2990 },
        { db: ctx.appDb },
      );
      expect(isErr(attPrice) && attPrice.error.code === "FORBIDDEN").toBe(true);

      const pharmPrice = await updateProductPrice(
        pharmacist,
        { productId: created.value.id, priceCents: 2990 },
        { db: ctx.appDb },
      );
      expect(isErr(pharmPrice) && pharmPrice.error.code === "FORBIDDEN").toBe(
        true,
      );

      // Manager updates price -> audit_log with before/after
      const mgrPrice = await updateProductPrice(
        manager,
        { productId: created.value.id, priceCents: 3490, promoPriceCents: 2990 },
        { db: ctx.appDb },
      );
      expect(isOk(mgrPrice)).toBe(true);

      const [audit] = await ctx.appDb
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, "product.price_update"),
            eq(auditLog.entityId, created.value.id),
          ),
        )
        .orderBy(desc(auditLog.createdAt))
        .limit(1);

      expect(audit?.payload).toMatchObject({
        before: { priceCents: 0, promoPriceCents: null },
        after: { priceCents: 3490, promoPriceCents: 2990 },
      });
    });

    it("F2-02 AC-8 & AC-9: concurrent slug collision generates -2, slug is immutable after publish, and search_vector matches accented/unaccented", async () => {
      const cat = await makeSellableCategory(false);
      const brandRes = await createBrand(
        manager,
        { name: "Dermacare" },
        { db: ctx.appDb },
      );
      expect(isOk(brandRes)).toBe(true);
      if (!isOk(brandRes)) return;

      // Concurrent creations with identical name -> Promise.all resolves with slug and slug-2
      const [resA, resB] = await Promise.all([
        createProduct(
          pharmacist,
          {
            name: "Água micelar Café",
            description:
              "Água micelar suave para limpeza facial diária sem enxágue 200 ml.",
            categoryId: cat.id,
            brandId: brandRes.value.id,
          },
          { db: ctx.appDb },
        ),
        createProduct(
          pharmacist,
          {
            name: "Água micelar Café",
            description:
              "Água micelar suave para limpeza facial diária edição especial 200 ml.",
            categoryId: cat.id,
            brandId: brandRes.value.id,
          },
          { db: ctx.appDb },
        ),
      ]);

      expect(isOk(resA)).toBe(true);
      expect(isOk(resB)).toBe(true);
      if (!isOk(resA) || !isOk(resB)) return;

      const slugs = [resA.value.slug, resB.value.slug].sort();
      expect(slugs).toEqual(["agua-micelar-cafe", "agua-micelar-cafe-2"]);

      // AC-9: Accented and unaccented searches return the same products via search_vector
      const accented = await listProducts(
        manager,
        { query: "Água micelar Café", brandId: brandRes.value.id },
        { db: ctx.appDb },
      );
      const unaccented = await listProducts(
        manager,
        { query: "agua micelar cafe", brandId: brandRes.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(accented) && isOk(unaccented)).toBe(true);
      if (isOk(accented) && isOk(unaccented)) {
        expect(accented.value.items.map((p) => p.id).sort()).toEqual(
          unaccented.value.items.map((p) => p.id).sort(),
        );
        expect(accented.value.total).toBe(2);
      }

      // Publish product A -> slug becomes immutable even if name is updated later
      const originalSlug = resA.value.slug;
      await updateProductPrice(
        manager,
        { productId: resA.value.id, priceCents: 4290 },
        { db: ctx.appDb },
      );
      await attachDummyImage(resA.value.id);
      const published = await publishProduct(
        manager,
        { productId: resA.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(published)).toBe(true);

      const renamed = await updateProduct(
        manager,
        {
          productId: resA.value.id,
          name: "Água Micelar Renovada 200 ml",
          description:
            "Água micelar suave para limpeza facial diária sem enxágue 200 ml.",
          categoryId: cat.id,
          brandId: brandRes.value.id,
        },
        { db: ctx.appDb },
      );
      expect(isOk(renamed)).toBe(true);
      if (isOk(renamed)) {
        expect(renamed.value.slug).toBe(originalSlug);
      }
    });

    it("F2-02 AC-11 & AC-12: editing published description to medicine text demotes to draft, archived cannot be published without unarchive, and DELETE on product is revoked", async () => {
      const cat = await makeSellableCategory(false);
      const created = await createProduct(
        manager,
        {
          name: "Loção Corporal 200 ml",
          description:
            "Loção hidratante corporal de rápida absorção para pele normal a seca.",
          categoryId: cat.id,
        },
        { db: ctx.appDb },
      );
      expect(isOk(created)).toBe(true);
      if (!isOk(created)) return;

      await updateProductPrice(
        manager,
        { productId: created.value.id, priceCents: 2990 },
        { db: ctx.appDb },
      );
      await attachDummyImage(created.value.id);
      const pub = await publishProduct(
        manager,
        { productId: created.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(pub)).toBe(true);

      // AC-11: Editing description of published product to "Xarope 120 mg" demotes back to draft with audit
      const edited = await updateProduct(
        manager,
        {
          productId: created.value.id,
          name: "Loção Corporal 200 ml",
          description:
            "Xarope 120 mg indicado para alívio de sintomas respiratórios.",
          categoryId: cat.id,
        },
        { db: ctx.appDb },
      );
      expect(isOk(edited)).toBe(true);
      if (isOk(edited)) {
        expect(edited.value.status).toBe("draft");
        expect(edited.value.demotedToDraft).toBe(true);
      }

      // Restore clean description and archive
      await updateProduct(
        manager,
        {
          productId: created.value.id,
          name: "Loção Corporal 200 ml",
          description:
            "Loção hidratante corporal de rápida absorção para pele normal a seca.",
          categoryId: cat.id,
        },
        { db: ctx.appDb },
      );
      const archived = await archiveProduct(
        manager,
        { productId: created.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(archived)).toBe(true);

      // AC-12: Publishing an archived product directly must fail
      const pubArchived = await publishProduct(
        admin,
        { productId: created.value.id },
        { db: ctx.appDb },
      );
      expect(isErr(pubArchived)).toBe(true);
      if (isErr(pubArchived)) {
        expect(pubArchived.error.code).toBe("PUBLISH_BLOCKED");
      }

      // Explicit unarchive -> draft -> publish succeeds
      const unarchived = await unarchiveProduct(
        manager,
        { productId: created.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(unarchived) && unarchived.value.status === "draft").toBe(true);

      const repub = await publishProduct(
        manager,
        { productId: created.value.id },
        { db: ctx.appDb },
      );
      expect(isOk(repub) && repub.value.status === "published").toBe(true);

      // No DELETE on product for `app` role (Drizzle 0.45+ wraps PG error in `cause`)
      let deleteErr: unknown = null;
      try {
        await ctx.appDb.delete(product).where(eq(product.id, created.value.id));
      } catch (err) {
        deleteErr = err;
      }
      expect(deleteErr).toBeTruthy();
      const deleteErrText = String(
        (deleteErr as { cause?: { message?: string } })?.cause?.message ??
          (deleteErr as Error)?.message ??
          deleteErr,
      );
      expect(deleteErrText).toMatch(/permission denied/i);
    });
  },
);
