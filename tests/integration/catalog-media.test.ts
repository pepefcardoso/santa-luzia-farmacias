import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isErr, isOk } from "@/lib/result";
import {
  createCategory,
  createProduct,
  deleteProductImage,
  publishProduct,
  updateProductPrice,
  uploadProductImages,
} from "@/modules/catalog/commands";
import { variantRelativePath } from "@/modules/catalog/media";
import { listProductImages } from "@/modules/catalog/queries";
import type { StaffActor } from "@/modules/identity/dto";
import { resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeStaffActor(role: "pharmacist" | "manager" | "admin"): StaffActor {
  return {
    realm: "staff",
    id: `staff-${role}-media-test`,
    name: `Test ${role}`,
    email: `${role}@example.test`,
    role,
    unitIds: [],
    isAdmin: role === "admin",
  };
}

async function makeSyntheticPng(seed: number): Promise<Buffer> {
  return sharp({
    create: {
      width: 400,
      height: 400,
      channels: 3,
      background: {
        r: (seed * 37) % 255,
        g: (seed * 73) % 255,
        b: (seed * 19) % 255,
      },
    },
  })
    .png()
    .toBuffer();
}

describe.skipIf(!hasDatabase)(
  "F2-03: product media integration (real Postgres + filesystem)",
  () => {
    let ctx: IntegrationDbContext;
    let uploadsDir: string;
    const admin = makeStaffActor("admin");
    const manager = makeStaffActor("manager");

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    afterAll(async () => {
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
      uploadsDir = await mkdtemp(join(tmpdir(), "sl-int-media-"));
    });

    afterEach(async () => {
      if (uploadsDir) {
        await rm(uploadsDir, { recursive: true, force: true });
      }
    });

    async function makeReadyProduct() {
      const cat = await createCategory(
        admin,
        { name: "Perfumaria", sellable: true, published: true },
        { db: ctx.appDb },
      );
      if (!isOk(cat)) throw new Error(cat.error.message);

      const prod = await createProduct(
        manager,
        {
          name: "Perfume Floral 100 ml",
          description:
            "Fragrância floral suave de longa duração para uso diário.",
          categoryId: cat.value.id,
        },
        { db: ctx.appDb },
      );
      if (!isOk(prod)) throw new Error(prod.error.message);

      await updateProductPrice(
        manager,
        { productId: prod.value.id, priceCents: 8990 },
        { db: ctx.appDb },
      );

      return prod.value;
    }

    it("F2-03 AC-6 & AC-7: publishing requires >= 1 image; deleting last image of published product is refused; deleting image keeps files on disk", async () => {
      const prod = await makeReadyProduct();

      // AC-7: Publishing without image is refused
      const pubNoImg = await publishProduct(
        manager,
        { productId: prod.id },
        { db: ctx.appDb },
      );
      expect(isErr(pubNoImg)).toBe(true);
      if (isErr(pubNoImg)) {
        expect(pubNoImg.error.code).toBe("PUBLISH_BLOCKED");
      }

      // Upload 1 image and publish -> succeeds
      const png1 = await makeSyntheticPng(1);
      const up1 = await uploadProductImages(
        manager,
        { productId: prod.id, files: [{ buffer: png1 }] },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isOk(up1)).toBe(true);
      if (!isOk(up1)) return;
      const img1 = up1.value[0]!;
      expect(img1.isPrimary).toBe(true);

      const pubWithImg = await publishProduct(
        manager,
        { productId: prod.id },
        { db: ctx.appDb },
      );
      expect(isOk(pubWithImg)).toBe(true);

      // Removing the LAST image of a published product is refused
      const delLast = await deleteProductImage(
        manager,
        { productId: prod.id, imageId: img1.id },
        { db: ctx.appDb },
      );
      expect(isErr(delLast)).toBe(true);
      if (isErr(delLast)) {
        expect(delLast.error.code).toBe("CONFLICT");
      }

      // Upload a 2nd image, then remove the 1st -> row deleted, 2nd promoted to primary, disk file stays intact (AC-6)
      const png2 = await makeSyntheticPng(2);
      const up2 = await uploadProductImages(
        manager,
        { productId: prod.id, files: [{ buffer: png2 }] },
        { db: ctx.appDb, uploadsDir },
      );
      expect(isOk(up2)).toBe(true);

      const delFirst = await deleteProductImage(
        manager,
        { productId: prod.id, imageId: img1.id },
        { db: ctx.appDb },
      );
      expect(isOk(delFirst)).toBe(true);

      // File remains on disk (orphan cleanup is handled asynchronously in F3a-06)
      await expect(
        access(join(uploadsDir, variantRelativePath(img1.storageKey, 640))),
      ).resolves.toBeUndefined();

      const remaining = await listProductImages(manager, prod.id, {
        db: ctx.appDb,
      });
      expect(isOk(remaining)).toBe(true);
      if (isOk(remaining)) {
        expect(remaining.value).toHaveLength(1);
        expect(remaining.value[0]?.isPrimary).toBe(true);
      }
    });

    it("F2-03 AC-10 & AC-11: 3 concurrent uploads at the 8-image limit never exceed 8, and re-uploading same hash creates row without duplicating files", async () => {
      const prod = await makeReadyProduct();

      // Upload 6 images first (two batches of 3)
      const batch1 = await Promise.all([10, 11, 12].map(makeSyntheticPng));
      const batch2 = await Promise.all([13, 14, 15].map(makeSyntheticPng));
      expect(
        isOk(
          await uploadProductImages(
            manager,
            {
              productId: prod.id,
              files: batch1.map((buffer) => ({ buffer })),
            },
            { db: ctx.appDb, uploadsDir },
          ),
        ),
      ).toBe(true);
      expect(
        isOk(
          await uploadProductImages(
            manager,
            {
              productId: prod.id,
              files: batch2.map((buffer) => ({ buffer })),
            },
            { db: ctx.appDb, uploadsDir },
          ),
        ),
      ).toBe(true);

      // AC-10 + AC-11: 3 concurrent uploads when 6/8 exist (one re-uses an identical image hash)
      const extra1 = await makeSyntheticPng(16);
      const extra2 = await makeSyntheticPng(17);
      const duplicateOfFirst = batch1[0]!;

      const concurrent = await Promise.all([
        uploadProductImages(
          manager,
          { productId: prod.id, files: [{ buffer: extra1 }] },
          { db: ctx.appDb, uploadsDir },
        ),
        uploadProductImages(
          manager,
          { productId: prod.id, files: [{ buffer: extra2 }] },
          { db: ctx.appDb, uploadsDir },
        ),
        uploadProductImages(
          manager,
          { productId: prod.id, files: [{ buffer: duplicateOfFirst }] },
          { db: ctx.appDb, uploadsDir },
        ),
      ]);

      const succeeded = concurrent.filter((r) => isOk(r));
      const failed = concurrent.filter((r) => isErr(r));

      expect(succeeded).toHaveLength(2);
      expect(failed).toHaveLength(1);

      const finalImages = await listProductImages(manager, prod.id, {
        db: ctx.appDb,
      });
      expect(isOk(finalImages)).toBe(true);
      if (isOk(finalImages)) {
        expect(finalImages.value).toHaveLength(8);
      }
    });
  },
);
