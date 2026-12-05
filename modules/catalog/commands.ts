import "server-only";
import { eq, sql } from "drizzle-orm";
import { invalidateTags } from "@/lib/cache-tags";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { authorize, type Actor } from "@/modules/identity/queries";
import {
  createBrandInputSchema,
  createCategoryInputSchema,
  createProductInputSchema,
  deleteBrandInputSchema,
  deleteCategoryInputSchema,
  productIdInputSchema,
  updateBrandInputSchema,
  updateCategoryInputSchema,
  updateProductInputSchema,
  updateProductPriceInputSchema,
  type BrandDto,
  type CatalogError,
  type CategoryDto,
  type CreateBrandInput,
  type CreateCategoryInput,
  type CreateProductInput,
  type ProductDto,
  type UpdateBrandInput,
  type UpdateCategoryInput,
  type UpdateProductInput,
  type UpdateProductPriceInput,
} from "./dto";
import { getProductById } from "./queries";
import {
  evaluatePublishRules,
  slugify,
  validatePromoPricing,
} from "./rules";
import { brand, category, product, productImage } from "./schema";

const MAX_SLUG_RETRIES = 25;

/**
 * Cache invalidation hook for public catalog pages and queries (F2-07 AC-9, AC-14).
 */
export function invalidateCatalogCache(slugs?: readonly string[]): void {
  const tags = ["catalog"];
  if (slugs) {
    for (const slug of slugs) {
      if (slug) tags.push(`product:${slug}`);
    }
  }
  invalidateTags(tags);
}

interface PgErrorLike {
  code?: string;
  constraint?: string;
  cause?: PgErrorLike;
}

function extractPgError(error: unknown): { code?: string; constraint?: string } {
  if (!error || typeof error !== "object") {
    return {};
  }
  const pgErr = error as PgErrorLike;
  if (typeof pgErr.code === "string") {
    return { code: pgErr.code, constraint: pgErr.constraint };
  }
  if (pgErr.cause && typeof pgErr.cause === "object") {
    return extractPgError(pgErr.cause);
  }
  return {};
}

function mapProductUniqueConflict(constraint?: string): CatalogError | null {
  switch (constraint) {
    case "product_ean_unique_idx":
      return {
        code: "CONFLICT",
        message: "Já existe outro produto cadastrado com este EAN.",
      };
    case "product_sku_unique_idx":
      return {
        code: "CONFLICT",
        message: "Já existe outro produto cadastrado com este SKU.",
      };
    case "product_trier_code_unique_idx":
      return {
        code: "CONFLICT",
        message: "Já existe outro produto cadastrado com este código Trier.",
      };
    default:
      return null;
  }
}

function getActorMeta(actor: Actor): { id: string | null; role: string } {
  return {
    id: actor.realm === "staff" ? actor.id : null,
    role: actor.realm === "staff" ? actor.role : actor.realm,
  };
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export async function createCategory(
  actor: Actor,
  rawInput: CreateCategoryInput,
  deps?: { db?: AppDatabase },
): Promise<Result<CategoryDto, CatalogError>> {
  const authz = authorize(actor, "catalog.manage_taxonomy");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = createCategoryInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados da categoria inválidos.",
    });
  }

  const input = parsed.data;
  if (input.sellable || input.requiresReview) {
    const sellableAuthz = authorize(actor, "category.configure_sellable");
    if (isErr(sellableAuthz)) {
      return err({
        code: sellableAuthz.error.code,
        message:
          "Apenas administradores podem marcar categorias como vendáveis ou com revisão obrigatória.",
      });
    }
  }

  const db = deps?.db ?? getDb();

  if (input.parentId) {
    const [parent] = await db
      .select({ id: category.id, parentId: category.parentId })
      .from(category)
      .where(eq(category.id, input.parentId))
      .limit(1);

    if (!parent) {
      return err({
        code: "NOT_FOUND",
        message: "Categoria pai não encontrada.",
      });
    }

    if (parent.parentId !== null) {
      return err({
        code: "VALIDATION_ERROR",
        message: "Categorias suportam no máximo 2 níveis de hierarquia.",
      });
    }
  }

  const baseSlug = slugify(input.name);
  const actorMeta = getActorMeta(actor);

  for (let attempt = 1; attempt <= MAX_SLUG_RETRIES; attempt++) {
    const candidateSlug = attempt === 1 ? baseSlug : `${baseSlug}-${attempt}`;
    try {
      const created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(category)
          .values({
            parentId: input.parentId,
            slug: candidateSlug,
            name: input.name,
            sort: input.sort,
            sellable: input.sellable,
            requiresReview: input.requiresReview,
            published: input.published,
          })
          .returning();

        if (!row) {
          throw new Error("Failed to insert category");
        }

        await recordAudit(tx, {
          actor: actorMeta,
          action: "catalog.category_create",
          entityType: "category",
          entityId: row.id,
          payload: {
            slug: row.slug,
            sellable: row.sellable,
            requiresReview: row.requiresReview,
            published: row.published,
          },
        });

        return row;
      });

      invalidateCatalogCache();
      return ok({
        id: created.id,
        parentId: created.parentId,
        slug: created.slug,
        name: created.name,
        sort: created.sort,
        sellable: created.sellable,
        requiresReview: created.requiresReview,
        published: created.published,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      });
    } catch (error) {
      const pg = extractPgError(error);
      if (pg.code === "23505" && pg.constraint === "category_slug_unique") {
        continue;
      }
      throw error;
    }
  }

  return err({
    code: "CONFLICT",
    message: "Não foi possível gerar um slug único para a categoria.",
  });
}

export async function updateCategory(
  actor: Actor,
  rawInput: UpdateCategoryInput,
  deps?: { db?: AppDatabase },
): Promise<Result<CategoryDto, CatalogError>> {
  const authz = authorize(actor, "catalog.manage_taxonomy");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = updateCategoryInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados da categoria inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();

  const [existing] = await db
    .select()
    .from(category)
    .where(eq(category.id, input.categoryId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Categoria não encontrada." });
  }

  const nextSellable = input.sellable ?? existing.sellable;
  const nextRequiresReview = input.requiresReview ?? existing.requiresReview;
  const nextPublished = input.published ?? existing.published;

  if (
    nextSellable !== existing.sellable ||
    nextRequiresReview !== existing.requiresReview
  ) {
    const sellableAuthz = authorize(actor, "category.configure_sellable");
    if (isErr(sellableAuthz)) {
      return err({
        code: sellableAuthz.error.code,
        message:
          "Apenas administradores podem alterar se uma categoria é vendável ou exige revisão.",
      });
    }
  }

  if (input.parentId === existing.id) {
    return err({
      code: "VALIDATION_ERROR",
      message: "Uma categoria não pode ser pai de si mesma.",
    });
  }

  if (input.parentId) {
    const [parent] = await db
      .select({ id: category.id, parentId: category.parentId })
      .from(category)
      .where(eq(category.id, input.parentId))
      .limit(1);

    if (!parent) {
      return err({
        code: "NOT_FOUND",
        message: "Categoria pai não encontrada.",
      });
    }

    if (parent.parentId !== null) {
      return err({
        code: "VALIDATION_ERROR",
        message: "Categorias suportam no máximo 2 níveis de hierarquia.",
      });
    }

    // Also ensure this category doesn't already have children (would create 3 levels)
    const [child] = await db
      .select({ id: category.id })
      .from(category)
      .where(eq(category.parentId, existing.id))
      .limit(1);

    if (child) {
      return err({
        code: "VALIDATION_ERROR",
        message:
          "Esta categoria possui subcategorias e não pode ser movida para o segundo nível.",
      });
    }
  }

  const actorMeta = getActorMeta(actor);
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(category)
      .set({
        name: input.name,
        parentId: input.parentId,
        sort: input.sort,
        sellable: nextSellable,
        requiresReview: nextRequiresReview,
        published: nextPublished,
        updatedAt: new Date(),
      })
      .where(eq(category.id, existing.id))
      .returning();

    if (!row) {
      throw new Error("Failed to update category");
    }

    await recordAudit(tx, {
      actor: actorMeta,
      action: "catalog.category_update",
      entityType: "category",
      entityId: row.id,
      payload: {
        before: {
          sellable: existing.sellable,
          requiresReview: existing.requiresReview,
          published: existing.published,
        },
        after: {
          sellable: row.sellable,
          requiresReview: row.requiresReview,
          published: row.published,
        },
      },
    });

    return row;
  });

  invalidateCatalogCache();
  return ok({
    id: updated.id,
    parentId: updated.parentId,
    slug: updated.slug,
    name: updated.name,
    sort: updated.sort,
    sellable: updated.sellable,
    requiresReview: updated.requiresReview,
    published: updated.published,
    createdAt: updated.createdAt.toISOString(),
    updatedAt: updated.updatedAt.toISOString(),
  });
}

export async function deleteCategory(
  actor: Actor,
  rawInput: { categoryId: string },
  deps?: { db?: AppDatabase },
): Promise<Result<{ deletedId: string }, CatalogError>> {
  const authz = authorize(actor, "catalog.manage_taxonomy");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = deleteCategoryInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Categoria inválida.",
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(category)
    .where(eq(category.id, parsed.data.categoryId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Categoria não encontrada." });
  }

  const actorMeta = getActorMeta(actor);
  try {
    await db.transaction(async (tx) => {
      await tx.delete(category).where(eq(category.id, existing.id));
      await recordAudit(tx, {
        actor: actorMeta,
        action: "catalog.category_delete",
        entityType: "category",
        entityId: existing.id,
        payload: { slug: existing.slug },
      });
    });
  } catch (error) {
    const pg = extractPgError(error);
    if (pg.code === "23503") {
      return err({
        code: "CONFLICT",
        message:
          "Não é possível remover uma categoria que possui produtos ou subcategorias vinculados.",
      });
    }
    throw error;
  }

  invalidateCatalogCache();
  return ok({ deletedId: existing.id });
}

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

export async function createBrand(
  actor: Actor,
  rawInput: CreateBrandInput,
  deps?: { db?: AppDatabase },
): Promise<Result<BrandDto, CatalogError>> {
  const authz = authorize(actor, "catalog.manage_taxonomy");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = createBrandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados da marca inválidos.",
    });
  }

  const db = deps?.db ?? getDb();
  const baseSlug = slugify(parsed.data.name);
  const actorMeta = getActorMeta(actor);

  for (let attempt = 1; attempt <= MAX_SLUG_RETRIES; attempt++) {
    const candidateSlug = attempt === 1 ? baseSlug : `${baseSlug}-${attempt}`;
    try {
      const created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(brand)
          .values({
            slug: candidateSlug,
            name: parsed.data.name,
          })
          .returning();

        if (!row) {
          throw new Error("Failed to insert brand");
        }

        await recordAudit(tx, {
          actor: actorMeta,
          action: "catalog.brand_create",
          entityType: "brand",
          entityId: row.id,
          payload: { slug: row.slug },
        });

        return row;
      });

      invalidateCatalogCache();
      return ok({
        id: created.id,
        slug: created.slug,
        name: created.name,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      });
    } catch (error) {
      const pg = extractPgError(error);
      if (pg.code === "23505" && pg.constraint === "brand_slug_unique") {
        continue;
      }
      throw error;
    }
  }

  return err({
    code: "CONFLICT",
    message: "Não foi possível gerar um slug único para a marca.",
  });
}

export async function updateBrand(
  actor: Actor,
  rawInput: UpdateBrandInput,
  deps?: { db?: AppDatabase },
): Promise<Result<BrandDto, CatalogError>> {
  const authz = authorize(actor, "catalog.manage_taxonomy");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = updateBrandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados da marca inválidos.",
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(brand)
    .where(eq(brand.id, parsed.data.brandId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Marca não encontrada." });
  }

  const actorMeta = getActorMeta(actor);
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(brand)
      .set({ name: parsed.data.name, updatedAt: new Date() })
      .where(eq(brand.id, existing.id))
      .returning();

    if (!row) {
      throw new Error("Failed to update brand");
    }

    await recordAudit(tx, {
      actor: actorMeta,
      action: "catalog.brand_update",
      entityType: "brand",
      entityId: row.id,
      payload: { slug: row.slug },
    });

    return row;
  });

  invalidateCatalogCache();
  return ok({
    id: updated.id,
    slug: updated.slug,
    name: updated.name,
    createdAt: updated.createdAt.toISOString(),
    updatedAt: updated.updatedAt.toISOString(),
  });
}

export async function deleteBrand(
  actor: Actor,
  rawInput: { brandId: string },
  deps?: { db?: AppDatabase },
): Promise<Result<{ deletedId: string }, CatalogError>> {
  const authz = authorize(actor, "catalog.manage_taxonomy");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = deleteBrandInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Marca inválida.",
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(brand)
    .where(eq(brand.id, parsed.data.brandId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Marca não encontrada." });
  }

  const actorMeta = getActorMeta(actor);
  await db.transaction(async (tx) => {
    await tx.delete(brand).where(eq(brand.id, existing.id));
    await recordAudit(tx, {
      actor: actorMeta,
      action: "catalog.brand_delete",
      entityType: "brand",
      entityId: existing.id,
      payload: { slug: existing.slug },
    });
  });

  invalidateCatalogCache();
  return ok({ deletedId: existing.id });
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

/**
 * Creates a draft product with `priceCents = 0` (`product.edit`).
 * Retries slug with `-2`, `-3`, ... on concurrent unique collisions.
 */
export async function createProduct(
  actor: Actor,
  rawInput: CreateProductInput,
  deps?: { db?: AppDatabase },
): Promise<Result<ProductDto, CatalogError>> {
  const authz = authorize(actor, "product.edit");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = createProductInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados do produto inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();

  const [cat] = await db
    .select({ id: category.id })
    .from(category)
    .where(eq(category.id, input.categoryId))
    .limit(1);

  if (!cat) {
    return err({ code: "NOT_FOUND", message: "Categoria não encontrada." });
  }

  if (input.brandId) {
    const [br] = await db
      .select({ id: brand.id })
      .from(brand)
      .where(eq(brand.id, input.brandId))
      .limit(1);

    if (!br) {
      return err({ code: "NOT_FOUND", message: "Marca não encontrada." });
    }
  }

  const baseSlug = slugify(input.name);
  const actorMeta = getActorMeta(actor);

  for (let attempt = 1; attempt <= MAX_SLUG_RETRIES; attempt++) {
    const candidateSlug = attempt === 1 ? baseSlug : `${baseSlug}-${attempt}`;
    try {
      const createdId = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(product)
          .values({
            slug: candidateSlug,
            name: input.name,
            description: input.description,
            categoryId: input.categoryId,
            brandId: input.brandId,
            ean: input.ean,
            sku: input.sku,
            trierCode: input.trierCode,
            priceCents: 0,
            maxPerCart: input.maxPerCart,
            status: "draft",
            publishedOnce: false,
            createdBy: actorMeta.id,
          })
          .returning({ id: product.id, slug: product.slug });

        if (!inserted) {
          throw new Error("Failed to insert product");
        }

        await recordAudit(tx, {
          actor: actorMeta,
          action: "product.create",
          entityType: "product",
          entityId: inserted.id,
          payload: {
            slug: inserted.slug,
            categoryId: input.categoryId,
            status: "draft",
          },
        });

        return inserted.id;
      });

      invalidateCatalogCache();
      const loaded = await getProductById(actor, createdId, { db });
      if (isErr(loaded) || !loaded.value) {
        return err({
          code: "INTERNAL_ERROR",
          message: "Produto criado, mas não foi possível carregá-lo.",
        });
      }
      return ok(loaded.value);
    } catch (error) {
      const pg = extractPgError(error);
      if (pg.code === "23505") {
        if (pg.constraint === "product_slug_unique") {
          continue;
        }
        const conflict = mapProductUniqueConflict(pg.constraint);
        if (conflict) {
          return err(conflict);
        }
      }
      throw error;
    }
  }

  return err({
    code: "CONFLICT",
    message: "Não foi possível gerar um slug único para o produto.",
  });
}

/**
 * Updates product editorial fields (`product.edit`).
 * - Strict schema rejects `priceCents`, `promo*`, `status` (AC-10).
 * - Slug is immutable after the first publication (`publishedOnce === true`).
 * - Editing name, description, or category on a published product re-evaluates
 *   publish rules (including `scanText` and `requires_review`); if it fails or
 *   introduces medicine signals / review requirements, it automatically demotes
 *   back to `draft` with an audit log entry (AC-11).
 */
export async function updateProduct(
  actor: Actor,
  rawInput: UpdateProductInput,
  deps?: { db?: AppDatabase },
): Promise<Result<ProductDto & { demotedToDraft?: boolean }, CatalogError>> {
  const authz = authorize(actor, "product.edit");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = updateProductInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados do produto inválidos.",
    });
  }

  const input = parsed.data;
  const db = deps?.db ?? getDb();

  const [existing] = await db
    .select()
    .from(product)
    .where(eq(product.id, input.productId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }

  const [cat] = await db
    .select()
    .from(category)
    .where(eq(category.id, input.categoryId))
    .limit(1);

  if (!cat) {
    return err({ code: "NOT_FOUND", message: "Categoria não encontrada." });
  }

  if (input.brandId) {
    const [br] = await db
      .select({ id: brand.id })
      .from(brand)
      .where(eq(brand.id, input.brandId))
      .limit(1);

    if (!br) {
      return err({ code: "NOT_FOUND", message: "Marca não encontrada." });
    }
  }

  const changedFields: string[] = [];
  if (existing.name !== input.name) changedFields.push("name");
  if (existing.description !== input.description) changedFields.push("description");
  if (existing.categoryId !== input.categoryId) changedFields.push("categoryId");
  if (existing.brandId !== input.brandId) changedFields.push("brandId");
  if (existing.ean !== input.ean) changedFields.push("ean");
  if (existing.sku !== input.sku) changedFields.push("sku");
  if (existing.trierCode !== input.trierCode) changedFields.push("trierCode");
  if (existing.maxPerCart !== input.maxPerCart) changedFields.push("maxPerCart");

  const editorialChanged =
    existing.name !== input.name ||
    existing.description !== input.description ||
    existing.categoryId !== input.categoryId;

  let nextStatus = existing.status;
  let demotedToDraft = false;
  let demotionCodes: string[] = [];

  if (existing.status === "published" && editorialChanged) {
    const [imgCountRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(productImage)
      .where(eq(productImage.productId, existing.id));

    const evaluation = evaluatePublishRules({
      name: input.name,
      description: input.description,
      priceCents: existing.priceCents,
      status: existing.status,
      imageCount: imgCountRow?.count ?? 0,
      category: {
        sellable: cat.sellable,
        published: cat.published,
        requiresReview: cat.requiresReview,
      },
    });

    if (!evaluation.eligible || evaluation.requiresReview) {
      nextStatus = "draft";
      demotedToDraft = true;
      demotionCodes = !evaluation.eligible
        ? ["publish_rules_failed"]
        : evaluation.signals.length > 0
          ? Array.from(new Set(evaluation.signals.map((s) => s.code)))
          : ["category_requires_review"];
    }
  }

  // Slug is immutable after first publication
  const shouldUpdateSlug = !existing.publishedOnce && existing.name !== input.name;
  const baseSlug = shouldUpdateSlug ? slugify(input.name) : existing.slug;
  const maxAttempts = shouldUpdateSlug ? MAX_SLUG_RETRIES : 1;
  const actorMeta = getActorMeta(actor);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const candidateSlug =
      !shouldUpdateSlug || attempt === 1
        ? baseSlug
        : `${baseSlug}-${attempt}`;

    try {
      await db.transaction(async (tx) => {
        await tx
          .update(product)
          .set({
            slug: candidateSlug,
            name: input.name,
            description: input.description,
            categoryId: input.categoryId,
            brandId: input.brandId,
            ean: input.ean,
            sku: input.sku,
            trierCode: input.trierCode,
            maxPerCart: input.maxPerCart,
            status: nextStatus,
            updatedAt: new Date(),
          })
          .where(eq(product.id, existing.id));

        await recordAudit(tx, {
          actor: actorMeta,
          action: demotedToDraft
            ? "product.auto_unpublished_on_edit"
            : "product.update",
          entityType: "product",
          entityId: existing.id,
          payload: {
            changedFields,
            statusBefore: existing.status,
            statusAfter: nextStatus,
            ...(demotedToDraft ? { reasonCodes: demotionCodes } : {}),
          },
        });
      });

      invalidateCatalogCache([candidateSlug, existing.slug]);
      const loaded = await getProductById(actor, existing.id, { db });
      if (isErr(loaded) || !loaded.value) {
        return err({
          code: "INTERNAL_ERROR",
          message: "Produto atualizado, mas não foi possível carregá-lo.",
        });
      }
      return ok({ ...loaded.value, demotedToDraft });
    } catch (error) {
      const pg = extractPgError(error);
      if (pg.code === "23505") {
        if (shouldUpdateSlug && pg.constraint === "product_slug_unique") {
          continue;
        }
        const conflict = mapProductUniqueConflict(pg.constraint);
        if (conflict) {
          return err(conflict);
        }
      }
      throw error;
    }
  }

  return err({
    code: "CONFLICT",
    message: "Não foi possível gerar um slug único para o produto.",
  });
}

/**
 * Updates product price and promo window (`product.edit_price`: manager/admin only).
 * Records before/after in `audit_log` (AC-6, AC-7).
 */
export async function updateProductPrice(
  actor: Actor,
  rawInput: UpdateProductPriceInput,
  deps?: { db?: AppDatabase },
): Promise<Result<ProductDto, CatalogError>> {
  const authz = authorize(actor, "product.edit_price");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = updateProductPriceInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados de preço inválidos.",
    });
  }

  const input = parsed.data;
  const pricingCheck = validatePromoPricing({
    priceCents: input.priceCents,
    promoPriceCents: input.promoPriceCents,
    promoStartsAt: input.promoStartsAt,
    promoEndsAt: input.promoEndsAt,
  });

  if (!pricingCheck.valid) {
    return err({
      code: "VALIDATION_ERROR",
      message: pricingCheck.message,
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(product)
    .where(eq(product.id, input.productId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }

  // If setting price to 0 on a published product, demote to draft so a R$ 0,00 product is never published
  const nextStatus =
    existing.status === "published" && input.priceCents === 0
      ? "draft"
      : existing.status;

  const actorMeta = getActorMeta(actor);
  await db.transaction(async (tx) => {
    await tx
      .update(product)
      .set({
        priceCents: input.priceCents,
        promoPriceCents: input.promoPriceCents,
        promoStartsAt: input.promoStartsAt,
        promoEndsAt: input.promoEndsAt,
        status: nextStatus,
        updatedAt: new Date(),
      })
      .where(eq(product.id, existing.id));

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.price_update",
      entityType: "product",
      entityId: existing.id,
      payload: {
        before: {
          priceCents: existing.priceCents,
          promoPriceCents: existing.promoPriceCents,
          promoStartsAt: existing.promoStartsAt?.toISOString() ?? null,
          promoEndsAt: existing.promoEndsAt?.toISOString() ?? null,
        },
        after: {
          priceCents: input.priceCents,
          promoPriceCents: input.promoPriceCents,
          promoStartsAt: input.promoStartsAt?.toISOString() ?? null,
          promoEndsAt: input.promoEndsAt?.toISOString() ?? null,
        },
        statusAfter: nextStatus,
      },
    });
  });

  invalidateCatalogCache([existing.slug]);
  const loaded = await getProductById(actor, existing.id, { db });
  if (isErr(loaded) || !loaded.value) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Preço atualizado, mas não foi possível recarregar o produto.",
    });
  }
  return ok(loaded.value);
}

/**
 * Publishes a product after evaluating all ADR-006 and F2-02 rules (AC-1, AC-2, AC-12).
 */
export async function publishProduct(
  actor: Actor,
  rawInput: { productId: string },
  deps?: { db?: AppDatabase; clock?: Clock },
): Promise<Result<ProductDto, CatalogError>> {
  const parsed = productIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Produto inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const [row] = await db
    .select({
      product,
      category,
    })
    .from(product)
    .innerJoin(category, eq(product.categoryId, category.id))
    .where(eq(product.id, parsed.data.productId))
    .limit(1);

  if (!row) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }

  const [imgCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(productImage)
    .where(eq(productImage.productId, row.product.id));

  const evaluation = evaluatePublishRules({
    name: row.product.name,
    description: row.product.description,
    priceCents: row.product.priceCents,
    status: row.product.status,
    imageCount: imgCountRow?.count ?? 0,
    category: {
      sellable: row.category.sellable,
      published: row.category.published,
      requiresReview: row.category.requiresReview,
    },
  });

  // Check authorization according to whether review is required (AC-2)
  const requiredAction = evaluation.requiresReview
    ? "product.publish_review_required"
    : "product.publish";

  const authz = authorize(actor, requiredAction);
  if (isErr(authz)) {
    return err({
      code: authz.error.code,
      message: evaluation.requiresReview
        ? "Este produto exige revisão e publicação por um farmacêutico ou administrador."
        : authz.error.message,
    });
  }

  if (!evaluation.eligible) {
    return err({
      code: "PUBLISH_BLOCKED",
      message: evaluation.reasons[0] ?? "Produto não atende aos requisitos de publicação.",
      reasons: evaluation.reasons,
    });
  }

  const now = (deps?.clock ?? systemClock).now();
  const actorMeta = getActorMeta(actor);

  await db.transaction(async (tx) => {
    await tx
      .update(product)
      .set({
        status: "published",
        publishedOnce: true,
        ...(evaluation.requiresReview
          ? { reviewedBy: actorMeta.id, reviewedAt: now }
          : {}),
        updatedAt: now,
      })
      .where(eq(product.id, row.product.id));

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.publish",
      entityType: "product",
      entityId: row.product.id,
      payload: {
        statusBefore: row.product.status,
        statusAfter: "published",
        requiresReview: evaluation.requiresReview,
        signalCount: evaluation.signals.length,
      },
    });
  });

  invalidateCatalogCache([row.product.slug]);
  const loaded = await getProductById(actor, row.product.id, { db });
  if (isErr(loaded) || !loaded.value) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Produto publicado, mas não foi possível recarregá-lo.",
    });
  }
  return ok(loaded.value);
}

export async function unpublishProduct(
  actor: Actor,
  rawInput: { productId: string },
  deps?: { db?: AppDatabase },
): Promise<Result<ProductDto, CatalogError>> {
  const authz = authorize(actor, "product.publish");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = productIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Produto inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(product)
    .where(eq(product.id, parsed.data.productId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }

  const actorMeta = getActorMeta(actor);
  await db.transaction(async (tx) => {
    await tx
      .update(product)
      .set({ status: "draft", updatedAt: new Date() })
      .where(eq(product.id, existing.id));

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.unpublish",
      entityType: "product",
      entityId: existing.id,
      payload: { statusBefore: existing.status, statusAfter: "draft" },
    });
  });

  invalidateCatalogCache([existing.slug]);
  const loaded = await getProductById(actor, existing.id, { db });
  if (isErr(loaded) || !loaded.value) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível recarregar o produto.",
    });
  }
  return ok(loaded.value);
}

export async function archiveProduct(
  actor: Actor,
  rawInput: { productId: string },
  deps?: { db?: AppDatabase },
): Promise<Result<ProductDto, CatalogError>> {
  const authz = authorize(actor, "product.publish");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = productIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Produto inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(product)
    .where(eq(product.id, parsed.data.productId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }

  const actorMeta = getActorMeta(actor);
  await db.transaction(async (tx) => {
    await tx
      .update(product)
      .set({ status: "archived", updatedAt: new Date() })
      .where(eq(product.id, existing.id));

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.archive",
      entityType: "product",
      entityId: existing.id,
      payload: { statusBefore: existing.status, statusAfter: "archived" },
    });
  });

  invalidateCatalogCache([existing.slug]);
  const loaded = await getProductById(actor, existing.id, { db });
  if (isErr(loaded) || !loaded.value) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível recarregar o produto.",
    });
  }
  return ok(loaded.value);
}

/**
 * Explicit transition `archived` -> `draft` required before republishing (AC-12).
 */
export async function unarchiveProduct(
  actor: Actor,
  rawInput: { productId: string },
  deps?: { db?: AppDatabase },
): Promise<Result<ProductDto, CatalogError>> {
  const authz = authorize(actor, "product.publish");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = productIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Produto inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(product)
    .where(eq(product.id, parsed.data.productId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }

  if (existing.status !== "archived") {
    return err({
      code: "VALIDATION_ERROR",
      message: "Apenas produtos arquivados podem ser desarquivados.",
    });
  }

  const actorMeta = getActorMeta(actor);
  await db.transaction(async (tx) => {
    await tx
      .update(product)
      .set({ status: "draft", updatedAt: new Date() })
      .where(eq(product.id, existing.id));

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.unarchive",
      entityType: "product",
      entityId: existing.id,
      payload: { statusBefore: "archived", statusAfter: "draft" },
    });
  });

  invalidateCatalogCache([existing.slug]);
  const loaded = await getProductById(actor, existing.id, { db });
  if (isErr(loaded) || !loaded.value) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível recarregar o produto.",
    });
  }
  return ok(loaded.value);
}

export {
  deleteProductImage,
  reorderProductImages,
  setPrimaryProductImage,
  updateProductImageAlt,
  uploadProductImages,
  type MediaCommandDeps,
  type UploadProductImagesInput,
} from "./media-commands";

export {
  applyImportBatch,
  approveQuarantinedProduct,
  mapAndValidateImportBatch,
  rejectQuarantinedProduct,
  uploadImportCsv,
  type ImportCommandDeps,
} from "./import-commands";

export {
  cleanupOrphanMediaFiles,
  purgeOldImportRows,
  type OrphanMediaCleanupResult,
} from "./cleanup";
