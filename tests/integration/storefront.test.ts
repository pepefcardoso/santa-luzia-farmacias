import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { INTERNAL_CLIENT_IP_HEADER } from "@/lib/auth-constants";
import { setCacheTagListenerForTests } from "@/lib/cache-tags";
import { isOk } from "@/lib/result";
import {
  archiveProduct,
  createCategory,
  createProduct,
  publishProduct,
  unpublishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import {
  getPublicProductBySlug,
  listPublicProducts,
  listPublicSitemapData,
  searchPublicProducts,
} from "@/modules/catalog/queries";
import { product, productImage } from "@/modules/catalog/schema";
import type { StaffActor } from "@/modules/identity/dto";
import { setUnitProductStock } from "@/modules/inventory/commands";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import { proxy } from "@/proxy";
import { eq } from "drizzle-orm";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const admin: StaffActor = {
  realm: "staff",
  id: "staff-admin-storefront-test",
  name: "Admin Storefront",
  email: "admin@example.test",
  role: "admin",
  unitIds: [],
  isAdmin: true,
};

describe.skipIf(!hasDatabase)(
  "F2-07: public storefront queries, search, cache invalidation, and leak prevention (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    afterEach(() => {
      setCacheTagListenerForTests(null);
    });

    async function seedProduct(input: {
      name: string;
      categoryId: string;
      publish?: boolean;
      trierCode?: number;
      sku?: string;
    }) {
      const created = await createProduct(
        admin,
        {
          name: input.name,
          description:
            "Produto cosmético de uso diário testado dermatologicamente 400 ml.",
          categoryId: input.categoryId,
          trierCode: input.trierCode ?? null,
          sku: input.sku ?? null,
        },
        { db: ctx.appDb },
      );
      if (!isOk(created)) throw new Error(created.error.message);

      await updateProductPrice(
        admin,
        { productId: created.value.id, priceCents: 3590 },
        { db: ctx.appDb },
      );
      await ctx.appDb.insert(productImage).values({
        productId: created.value.id,
        storageKey: `cd/${"c".repeat(64)}`,
        width: 640,
        height: 640,
        alt: input.name,
        sort: 0,
        isPrimary: true,
      });

      if (input.publish) {
        const pub = await publishProduct(
          admin,
          { productId: created.value.id },
          { db: ctx.appDb },
        );
        if (!isOk(pub)) throw new Error(pub.error.message);
      }
      return created.value;
    }

    it("F2-07 AC-2, AC-3, AC-4, AC-13, AC-14, AC-16: visibility, accent/typo search, zero stock/internal leaks, and cache invalidation spy", async () => {
      const unitA = await makeUnitWithProfile(ctx, { slug: "sf-unit-a" });
      const sellableCat = await createCategory(
        admin,
        { name: "Cabelos", sellable: true, published: true },
        { db: ctx.appDb },
      );
      const blockedCat = await createCategory(
        admin,
        { name: "Interna", sellable: false, published: true },
        { db: ctx.appDb },
      );
      if (!isOk(sellableCat) || !isOk(blockedCat)) throw new Error("Cat setup");

      const visibleShampoo = await seedProduct({
        name: "Shampoo Hidratante 400 ml",
        categoryId: sellableCat.value.id,
        publish: true,
        trierCode: 7701,
        sku: "SECRET-SKU-1",
      });
      const visibleAgua = await seedProduct({
        name: "Água micelar Suave 200 ml",
        categoryId: sellableCat.value.id,
        publish: true,
      });
      const draftProd = await seedProduct({
        name: "Produto Rascunho 100 ml",
        categoryId: sellableCat.value.id,
        publish: false,
      });
      const archivedProd = await seedProduct({
        name: "Produto Arquivado 100 ml",
        categoryId: sellableCat.value.id,
        publish: true,
      });
      await archiveProduct(
        admin,
        { productId: archivedProd.id },
        { db: ctx.appDb },
      );
      const quarantinedProd = await seedProduct({
        name: "Produto Quarentena 100 ml",
        categoryId: sellableCat.value.id,
        publish: false,
      });
      await ctx.appDb
        .update(product)
        .set({ status: "quarantined", quarantineReason: "test_signal" })
        .where(eq(product.id, quarantinedProd.id));

      // Set stock = 7 for visibleShampoo (AC-3, AC-13)
      await setUnitProductStock(
        admin,
        {
          unitId: unitA.id,
          productId: visibleShampoo.id,
          newOnHand: 7,
          expectedVersion: 0,
        },
        { db: ctx.appDb },
      );

      // AC-2 & AC-16: Only published + sellable appear in listing, detail, search, sitemap
      const list = await listPublicProducts({}, { db: ctx.appDb });
      expect(list.items.map((i) => i.id).sort()).toEqual(
        [visibleShampoo.id, visibleAgua.id].sort(),
      );

      for (const hidden of [draftProd, archivedProd, quarantinedProd]) {
        expect(
          await getPublicProductBySlug(hidden.slug, { db: ctx.appDb }),
        ).toBeNull();
      }

      const sitemap = await listPublicSitemapData({ db: ctx.appDb });
      expect(sitemap.products.map((p) => p.slug).sort()).toEqual(
        [visibleShampoo.slug, visibleAgua.slug].sort(),
      );
      expect(sitemap.categories.map((c) => c.slug)).toEqual([
        sellableCat.value.slug,
      ]);

      // AC-3 & AC-13: Zero internal fields or stock numbers in public DTOs or availability map
      const detail = await getPublicProductBySlug(visibleShampoo.slug, {
        db: ctx.appDb,
      });
      const avail = await getAvailabilityMap(unitA.id, [visibleShampoo.id], {
        db: ctx.appDb,
      });
      const serialized = JSON.stringify({ list, detail, avail });
      expect(serialized).not.toContain("SECRET-SKU-1");
      expect(serialized).not.toContain("7701");
      expect(serialized).not.toMatch(/"(?:onHand|stock|quantity|trierCode|sku|createdBy|reviewedBy|quarantineReason|status)"/);
      expect(avail[visibleShampoo.id]).toBe("available");

      // AC-4: "agua micelar" finds "Água micelar" and "shampo" finds "Shampoo" (trigram)
      const fts = await searchPublicProducts("agua micelar", { db: ctx.appDb });
      expect(fts.map((p) => p.id)).toContain(visibleAgua.id);

      const trigram = await searchPublicProducts("shampo", { db: ctx.appDb });
      expect(trigram.map((p) => p.id)).toContain(visibleShampoo.id);

      // AC-9 & AC-14: Updating price and unpublishing call invalidateCatalogCache with expected tags
      const tagSpy = vi.fn();
      setCacheTagListenerForTests(tagSpy);

      await updateProductPrice(
        admin,
        { productId: visibleShampoo.id, priceCents: 3990 },
        { db: ctx.appDb },
      );
      expect(tagSpy).toHaveBeenCalledWith([
        "catalog",
        `product:${visibleShampoo.slug}`,
      ]);

      tagSpy.mockClear();
      await unpublishProduct(
        admin,
        { productId: visibleShampoo.id },
        { db: ctx.appDb },
      );
      expect(tagSpy).toHaveBeenCalledWith([
        "catalog",
        `product:${visibleShampoo.slug}`,
      ]);
    });

    it("F2-07 AC-15: proxy overwrites forged x-sl-client-ip header on /busca", () => {
      const req = new NextRequest("http://127.0.0.1:3000/busca?q=shampoo", {
        headers: {
          [INTERNAL_CLIENT_IP_HEADER]: "1.2.3.4",
          "x-forwarded-for": "198.51.100.42",
        },
      });
      const res = proxy(req);
      // proxy forwards the sanitized header via x-middleware-request-x-sl-client-ip
      const forwardedIp = res.headers.get(
        `x-middleware-request-${INTERNAL_CLIENT_IP_HEADER}`,
      );
      expect(forwardedIp).toBe("198.51.100.42");
    });
  },
);
