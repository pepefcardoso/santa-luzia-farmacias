import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { invalidateTags } from "@/lib/cache-tags";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { authorize, type Actor } from "@/modules/identity/queries";
import {
  deleteProductImageInputSchema,
  reorderProductImagesInputSchema,
  setPrimaryProductImageInputSchema,
  updateProductImageAltInputSchema,
  type CatalogError,
  type ProductImageDto,
} from "./dto";
import {
  MAX_FILES_PER_UPLOAD,
  MAX_IMAGES_PER_PRODUCT,
  MediaValidationError,
  processAndStoreProductImage,
} from "./media";
import { product, productImage } from "./schema";

const UPLOAD_RATE_LIMIT = {
  limit: 30,
  windowSeconds: 3600,
} as const;

function mapImageRow(row: typeof productImage.$inferSelect): ProductImageDto {
  return {
    id: row.id,
    productId: row.productId,
    storageKey: row.storageKey,
    width: row.width,
    height: row.height,
    alt: row.alt,
    sort: row.sort,
    isPrimary: row.isPrimary,
    createdAt: row.createdAt.toISOString(),
  };
}

function getActorMeta(actor: Actor): { id: string | null; role: string } {
  return {
    id: actor.realm === "staff" ? actor.id : null,
    role: actor.realm === "staff" ? actor.role : actor.realm,
  };
}

export interface UploadProductImagesInput {
  productId: string;
  files: ReadonlyArray<{
    buffer: Buffer;
    alt?: string;
  }>;
}

export interface MediaCommandDeps {
  db?: AppDatabase;
  uploadsDir?: string;
  clock?: Clock;
  onCacheInvalidate?: () => void;
}

/**
 * Processes and attaches up to 3 images sequentially to a product (F2-03).
 * - Enforces rate limit (30 uploads/hour per actor)
 * - Enforces max 8 images per product inside a transaction with row lock on `product` (AC-10)
 * - Deduplicates identical files by SHA-256 content hash (AC-11)
 */
export async function uploadProductImages(
  actor: Actor,
  input: UploadProductImagesInput,
  deps?: MediaCommandDeps,
): Promise<Result<ProductImageDto[], CatalogError>> {
  const authz = authorize(actor, "product.edit");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  if (input.files.length === 0) {
    return err({
      code: "VALIDATION_ERROR",
      message: "Selecione pelo menos uma imagem para enviar.",
    });
  }

  if (input.files.length > MAX_FILES_PER_UPLOAD) {
    return err({
      code: "VALIDATION_ERROR",
      message: `Envie no máximo ${MAX_FILES_PER_UPLOAD} imagens por vez.`,
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const actorMeta = getActorMeta(actor);

  // Per-actor upload rate limit (30/hour)
  const rlKey = `catalog_media_upload:${actorMeta.id ?? "anon"}`;
  for (let i = 0; i < input.files.length; i++) {
    const rl = await consume(rlKey, UPLOAD_RATE_LIMIT, { db, clock });
    if (!rl.allowed) {
      return err({
        code: "FORBIDDEN",
        message:
          "Limite de envios de imagens por hora atingido. Tente novamente mais tarde.",
      });
    }
  }

  const [existingProduct] = await db
    .select({ id: product.id, name: product.name })
    .from(product)
    .where(eq(product.id, input.productId))
    .limit(1);

  if (!existingProduct) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }

  const inserted: ProductImageDto[] = [];

  // Process ONE file at a time (never parallel sharp pipelines on 1 GB container)
  for (const file of input.files) {
    let processed;
    try {
      processed = await processAndStoreProductImage(file.buffer, {
        uploadsDir: deps?.uploadsDir,
      });
    } catch (error) {
      if (error instanceof MediaValidationError) {
        return err({ code: "VALIDATION_ERROR", message: error.message });
      }
      throw error;
    }

    const altText =
      file.alt && file.alt.trim().length > 0
        ? file.alt.trim().slice(0, 200)
        : existingProduct.name.slice(0, 200);

    const txRes = await db.transaction(async (tx) => {
      // Lock the product row to enforce MAX_IMAGES_PER_PRODUCT (8) under concurrency (AC-10)
      const [locked] = await tx
        .select({ id: product.id })
        .from(product)
        .where(eq(product.id, input.productId))
        .for("update")
        .limit(1);

      if (!locked) {
        return err<CatalogError>({
          code: "NOT_FOUND",
          message: "Produto não encontrado.",
        });
      }

      const [stats] = await tx
        .select({
          count: sql<number>`count(*)::int`,
          maxSort: sql<number>`coalesce(max(${productImage.sort}), -1)::int`,
        })
        .from(productImage)
        .where(eq(productImage.productId, input.productId));

      const currentCount = stats?.count ?? 0;
      if (currentCount >= MAX_IMAGES_PER_PRODUCT) {
        return err<CatalogError>({
          code: "CONFLICT",
          message: `Limite máximo de ${MAX_IMAGES_PER_PRODUCT} imagens por produto atingido.`,
        });
      }

      const isPrimary = currentCount === 0;
      const nextSort = (stats?.maxSort ?? -1) + 1;

      const [row] = await tx
        .insert(productImage)
        .values({
          productId: input.productId,
          storageKey: processed.storageKey,
          width: processed.width,
          height: processed.height,
          alt: altText,
          sort: nextSort,
          isPrimary,
        })
        .returning();

      if (!row) {
        throw new Error("Failed to insert product_image");
      }

      await recordAudit(tx, {
        actor: actorMeta,
        action: "product.image_upload",
        entityType: "product_image",
        entityId: row.id,
        payload: {
          productId: input.productId,
          storageKey: processed.storageKey,
          width: processed.width,
          height: processed.height,
          isPrimary,
          deduplicated: processed.deduplicated,
        },
      });

      return ok(mapImageRow(row));
    });

    if (isErr(txRes)) {
      return txRes;
    }

    inserted.push(txRes.value);
  }

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  return ok(inserted);
}

export async function setPrimaryProductImage(
  actor: Actor,
  rawInput: { productId: string; imageId: string },
  deps?: MediaCommandDeps,
): Promise<Result<ProductImageDto, CatalogError>> {
  const authz = authorize(actor, "product.edit");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = setPrimaryProductImageInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Imagem inválida.",
    });
  }

  const { productId, imageId } = parsed.data;
  const db = deps?.db ?? getDb();
  const actorMeta = getActorMeta(actor);

  const txRes = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: product.id })
      .from(product)
      .where(eq(product.id, productId))
      .for("update")
      .limit(1);

    if (!locked) {
      return err<CatalogError>({
        code: "NOT_FOUND",
        message: "Produto não encontrado.",
      });
    }

    const [target] = await tx
      .select()
      .from(productImage)
      .where(
        and(eq(productImage.id, imageId), eq(productImage.productId, productId)),
      )
      .limit(1);

    if (!target) {
      return err<CatalogError>({
        code: "NOT_FOUND",
        message: "Imagem não encontrada para este produto.",
      });
    }

    await tx
      .update(productImage)
      .set({ isPrimary: false })
      .where(
        and(eq(productImage.productId, productId), eq(productImage.isPrimary, true)),
      );

    const [updated] = await tx
      .update(productImage)
      .set({ isPrimary: true })
      .where(eq(productImage.id, imageId))
      .returning();

    if (!updated) {
      throw new Error("Failed to set primary product image");
    }

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.image_set_primary",
      entityType: "product_image",
      entityId: updated.id,
      payload: { productId, imageId: updated.id },
    });

    return ok(mapImageRow(updated));
  });

  if (isErr(txRes)) {
    return txRes;
  }

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  return txRes;
}

export async function reorderProductImages(
  actor: Actor,
  rawInput: { productId: string; imageIds: string[] },
  deps?: MediaCommandDeps,
): Promise<Result<ProductImageDto[], CatalogError>> {
  const authz = authorize(actor, "product.edit");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = reorderProductImagesInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Ordem de imagens inválida.",
    });
  }

  const { productId, imageIds } = parsed.data;
  const uniqueIds = new Set(imageIds);
  if (uniqueIds.size !== imageIds.length) {
    return err({
      code: "VALIDATION_ERROR",
      message: "Lista de imagens contém identificadores duplicados.",
    });
  }

  const db = deps?.db ?? getDb();
  const actorMeta = getActorMeta(actor);

  const txRes = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: product.id })
      .from(product)
      .where(eq(product.id, productId))
      .for("update")
      .limit(1);

    if (!locked) {
      return err<CatalogError>({
        code: "NOT_FOUND",
        message: "Produto não encontrado.",
      });
    }

    const existing = await tx
      .select({ id: productImage.id })
      .from(productImage)
      .where(eq(productImage.productId, productId));

    if (
      existing.length !== imageIds.length ||
      !existing.every((row) => uniqueIds.has(row.id))
    ) {
      return err<CatalogError>({
        code: "VALIDATION_ERROR",
        message:
          "A lista de ordenação deve conter exatamente todas as imagens do produto.",
      });
    }

    for (let idx = 0; idx < imageIds.length; idx++) {
      await tx
        .update(productImage)
        .set({ sort: idx })
        .where(
          and(
            eq(productImage.id, imageIds[idx]!),
            eq(productImage.productId, productId),
          ),
        );
    }

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.image_reorder",
      entityType: "product",
      entityId: productId,
      payload: { productId, imageCount: imageIds.length },
    });

    const rows = await tx
      .select()
      .from(productImage)
      .where(eq(productImage.productId, productId))
      .orderBy(asc(productImage.sort), asc(productImage.createdAt));

    return ok(rows.map(mapImageRow));
  });

  if (isErr(txRes)) {
    return txRes;
  }

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  return txRes;
}

export async function updateProductImageAlt(
  actor: Actor,
  rawInput: { productId: string; imageId: string; alt: string },
  deps?: MediaCommandDeps,
): Promise<Result<ProductImageDto, CatalogError>> {
  const authz = authorize(actor, "product.edit");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = updateProductImageAltInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Texto alternativo inválido.",
    });
  }

  const { productId, imageId, alt } = parsed.data;
  const db = deps?.db ?? getDb();
  const actorMeta = getActorMeta(actor);

  const [updated] = await db.transaction(async (tx) => {
    const rows = await tx
      .update(productImage)
      .set({ alt })
      .where(
        and(eq(productImage.id, imageId), eq(productImage.productId, productId)),
      )
      .returning();

    if (rows[0]) {
      await recordAudit(tx, {
        actor: actorMeta,
        action: "product.image_update_alt",
        entityType: "product_image",
        entityId: imageId,
        payload: { productId, imageId, updated: true },
      });
    }
    return rows;
  });

  if (!updated) {
    return err({
      code: "NOT_FOUND",
      message: "Imagem não encontrada para este produto.",
    });
  }

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  return ok(mapImageRow(updated));
}

/**
 * Deletes only the `product_image` row (no disk unlink — orphan cleanup runs in F3a-06, AC-6).
 * Refuses to delete the last remaining image of a `published` product.
 */
export async function deleteProductImage(
  actor: Actor,
  rawInput: { productId: string; imageId: string },
  deps?: MediaCommandDeps,
): Promise<Result<{ deletedId: string }, CatalogError>> {
  const authz = authorize(actor, "product.edit");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = deleteProductImageInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Imagem inválida.",
    });
  }

  const { productId, imageId } = parsed.data;
  const db = deps?.db ?? getDb();
  const actorMeta = getActorMeta(actor);

  const txRes = await db.transaction(async (tx) => {
    const [lockedProduct] = await tx
      .select({ id: product.id, status: product.status })
      .from(product)
      .where(eq(product.id, productId))
      .for("update")
      .limit(1);

    if (!lockedProduct) {
      return err<CatalogError>({
        code: "NOT_FOUND",
        message: "Produto não encontrado.",
      });
    }

    const images = await tx
      .select()
      .from(productImage)
      .where(eq(productImage.productId, productId))
      .orderBy(asc(productImage.sort), asc(productImage.createdAt));

    const target = images.find((img) => img.id === imageId);
    if (!target) {
      return err<CatalogError>({
        code: "NOT_FOUND",
        message: "Imagem não encontrada para este produto.",
      });
    }

    if (lockedProduct.status === "published" && images.length <= 1) {
      return err<CatalogError>({
        code: "CONFLICT",
        message:
          "Um produto publicado precisa ter pelo menos uma imagem. Despublique o produto ou envie outra imagem antes de remover esta.",
      });
    }

    await tx.delete(productImage).where(eq(productImage.id, imageId));

    // If the deleted image was primary, promote the next image in sort order
    if (target.isPrimary) {
      const nextPrimary = images.find((img) => img.id !== imageId);
      if (nextPrimary) {
        await tx
          .update(productImage)
          .set({ isPrimary: true })
          .where(eq(productImage.id, nextPrimary.id));
      }
    }

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.image_delete",
      entityType: "product_image",
      entityId: imageId,
      payload: {
        productId,
        imageId,
        storageKey: target.storageKey,
      },
    });

    return ok({ deletedId: imageId });
  });

  if (isErr(txRes)) {
    return txRes;
  }

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  return txRes;
}
