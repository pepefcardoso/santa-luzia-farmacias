import "server-only";
import { and, asc, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { listProductsForStockReview } from "@/modules/catalog/queries";
import {
  authorize,
  getStaffDisplayNames,
  type Actor,
} from "@/modules/identity/queries";
import { getSetting } from "@/modules/settings/queries";
import { computeAvailability, type AvailabilityStatus } from "./availability";
import { buildStockReviewCsv } from "./csv";
import type {
  InventoryError,
  StockLevelDto,
  StockMovementDto,
  StockReviewFilter,
  StockReviewPageDto,
  StockReviewRowDto,
} from "./dto";
import { stockLevel, stockMovement, stockReservation } from "./schema";

/**
 * Returns stock levels for a product across ONLY the units authorized for `actor` (`stock.view`).
 */
export async function getStock(
  actor: Actor,
  productId: string,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<StockLevelDto[], InventoryError>> {
  if (actor.realm !== "staff") {
    return err({
      code: "FORBIDDEN",
      message: "Acesso restrito à equipe autorizada.",
    });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const candidateUnits = actor.isAdmin
    ? await db
        .select({
          id: unit.id,
          name: unit.name,
          shortName: unit.shortName,
        })
        .from(unit)
        .where(eq(unit.active, true))
        .orderBy(asc(unit.name))
    : actor.unitIds.length > 0
      ? await db
          .select({
            id: unit.id,
            name: unit.name,
            shortName: unit.shortName,
          })
          .from(unit)
          .where(
            and(eq(unit.active, true), inArray(unit.id, [...actor.unitIds])),
          )
          .orderBy(asc(unit.name))
      : [];

  const authorizedUnits = candidateUnits.filter((u) =>
    isErr(authorize(actor, "stock.view", { unitId: u.id })) ? false : true,
  );

  if (authorizedUnits.length === 0) {
    return err({
      code: "FORBIDDEN",
      message: "Você não tem permissão para visualizar estoque de nenhuma unidade.",
    });
  }

  const unitIds = authorizedUnits.map((u) => u.id);

  const [levels, activeReservations] = await Promise.all([
    db
      .select()
      .from(stockLevel)
      .where(
        and(
          eq(stockLevel.productId, productId),
          inArray(stockLevel.unitId, unitIds),
        ),
      ),
    db
      .select({
        unitId: stockReservation.unitId,
        reserved: sql<number>`coalesce(sum(${stockReservation.qty}), 0)::int`,
      })
      .from(stockReservation)
      .where(
        and(
          eq(stockReservation.productId, productId),
          inArray(stockReservation.unitId, unitIds),
          eq(stockReservation.status, "active"),
          gt(stockReservation.expiresAt, now),
        ),
      )
      .groupBy(stockReservation.unitId),
  ]);

  const levelByUnit = new Map(levels.map((l) => [l.unitId, l]));
  const reservedByUnit = new Map(
    activeReservations.map((r) => [r.unitId, r.reserved]),
  );

  return ok(
    authorizedUnits.map((u) => {
      const row = levelByUnit.get(u.id);
      const onHand = row?.onHand ?? 0;
      const reserved = reservedByUnit.get(u.id) ?? 0;
      return {
        unitId: u.id,
        unitName: u.name,
        unitShortName: u.shortName,
        productId,
        onHand,
        reserved,
        available: Math.max(0, onHand - reserved),
        version: row?.version ?? 0,
        countedAt: row?.countedAt ? row.countedAt.toISOString() : null,
        updatedBy: row?.updatedBy ?? null,
        updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
      };
    }),
  );
}

/**
 * Public storefront availability map (`available | low | out`).
 * Applies `stock.safetyMargin` and `stock.lowThreshold` and NEVER exposes numeric stock quantities.
 */
export async function getAvailabilityMap(
  unitId: string,
  productIds: readonly string[],
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Record<string, AvailabilityStatus>> {
  if (productIds.length === 0) {
    return {};
  }

  const uniqueProductIds = Array.from(new Set(productIds)).sort();

  const query = async (): Promise<Record<string, AvailabilityStatus>> => {
    const db = deps?.db ?? getDb();
    const now = (deps?.clock ?? systemClock).now();

    const [margin, lowThreshold, levels, activeReservations] = await Promise.all([
      getSetting("stock.safetyMargin", { db }),
      getSetting("stock.lowThreshold", { db }),
      db
        .select({
          productId: stockLevel.productId,
          onHand: stockLevel.onHand,
        })
        .from(stockLevel)
        .where(
          and(
            eq(stockLevel.unitId, unitId),
            inArray(stockLevel.productId, uniqueProductIds),
          ),
        ),
      db
        .select({
          productId: stockReservation.productId,
          reserved: sql<number>`coalesce(sum(${stockReservation.qty}), 0)::int`,
        })
        .from(stockReservation)
        .where(
          and(
            eq(stockReservation.unitId, unitId),
            inArray(stockReservation.productId, uniqueProductIds),
            eq(stockReservation.status, "active"),
            gt(stockReservation.expiresAt, now),
          ),
        )
        .groupBy(stockReservation.productId),
    ]);

    const onHandByProduct = new Map(levels.map((l) => [l.productId, l.onHand]));
    const reservedByProduct = new Map(
      activeReservations.map((r) => [r.productId, r.reserved]),
    );

    const result: Record<string, AvailabilityStatus> = {};
    for (const productId of uniqueProductIds) {
      result[productId] = computeAvailability({
        onHand: onHandByProduct.get(productId) ?? 0,
        reserved: reservedByProduct.get(productId) ?? 0,
        margin,
        lowThreshold,
      });
    }
    return result;
  };

  if (deps?.db || deps?.clock) {
    return query();
  }

  try {
    const cached = unstable_cache(
      query,
      ["availability_map", unitId, ...uniqueProductIds],
      { tags: [`availability:${unitId}`, "settings"], revalidate: 60 },
    );
    return await cached();
  } catch {
    return query();
  }
}

export interface CartProductAvailability {
  status: AvailabilityStatus;
  /** Safe upper bound `min(effectiveAvailable, maxPerCart)` — never exposes raw `onHand`. */
  maxQty: number;
}

/**
 * Uncached availability + safe max quantity (`min(available, max_per_cart)`) for cart quoting (F3a-03).
 * Applies `stock.safetyMargin` and `stock.lowThreshold`. Never returns raw `onHand` or `reserved`.
 */
export async function getCartAvailabilityMap(
  unitId: string,
  items: ReadonlyArray<{ productId: string; maxPerCart: number }>,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Record<string, CartProductAvailability>> {
  if (items.length === 0) {
    return {};
  }

  const maxPerCartByProduct = new Map<string, number>();
  for (const item of items) {
    maxPerCartByProduct.set(item.productId, Math.max(0, item.maxPerCart));
  }
  const uniqueProductIds = Array.from(maxPerCartByProduct.keys()).sort();

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [margin, lowThreshold, levels, activeReservations] = await Promise.all([
    getSetting("stock.safetyMargin", { db, fresh: true }),
    getSetting("stock.lowThreshold", { db, fresh: true }),
    db
      .select({
        productId: stockLevel.productId,
        onHand: stockLevel.onHand,
      })
      .from(stockLevel)
      .where(
        and(
          eq(stockLevel.unitId, unitId),
          inArray(stockLevel.productId, uniqueProductIds),
        ),
      ),
    db
      .select({
        productId: stockReservation.productId,
        reserved: sql<number>`coalesce(sum(${stockReservation.qty}), 0)::int`,
      })
      .from(stockReservation)
      .where(
        and(
          eq(stockReservation.unitId, unitId),
          inArray(stockReservation.productId, uniqueProductIds),
          eq(stockReservation.status, "active"),
          gt(stockReservation.expiresAt, now),
        ),
      )
      .groupBy(stockReservation.productId),
  ]);

  const onHandByProduct = new Map(levels.map((l) => [l.productId, l.onHand]));
  const reservedByProduct = new Map(
    activeReservations.map((r) => [r.productId, r.reserved]),
  );

  const result: Record<string, CartProductAvailability> = {};
  for (const productId of uniqueProductIds) {
    const onHand = onHandByProduct.get(productId) ?? 0;
    const reserved = reservedByProduct.get(productId) ?? 0;
    const effective = Math.max(0, onHand - reserved - margin);
    const maxPerCart = maxPerCartByProduct.get(productId) ?? 0;

    result[productId] = {
      status: computeAvailability({ onHand, reserved, margin, lowThreshold }),
      maxQty: Math.min(effective, maxPerCart),
    };
  }

  return result;
}

/**
 * Lists recent immutable stock movements for a product + authorized unit.
 */
export async function listMovements(
  actor: Actor,
  input: { productId: string; unitId: string; limit?: number },
  deps?: { db?: DbExecutor },
): Promise<Result<StockMovementDto[], InventoryError>> {
  const authz = authorize(actor, "stock.view", { unitId: input.unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const limit = Math.min(Math.max(1, input.limit ?? 20), 100);

  const rows = await db
    .select()
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.productId, input.productId),
        eq(stockMovement.unitId, input.unitId),
      ),
    )
    .orderBy(desc(stockMovement.createdAt))
    .limit(limit);

  return ok(
    rows.map((row) => ({
      id: row.id,
      unitId: row.unitId,
      productId: row.productId,
      delta: row.delta,
      before: row.before,
      after: row.after,
      reason: row.reason,
      referenceType: row.referenceType,
      referenceId: row.referenceId,
      actorId: row.actorId,
      note: row.note,
      createdAt: row.createdAt.toISOString(),
    })),
  );
}

/**
 * Lists reviewable products (`draft` and `published`) with unit stock levels,
 * active non-expired reservation sums, reviewer names, and cursor pagination `(name, id)` (F2-05).
 */
export async function listStockReview(
  actor: Actor,
  filter: StockReviewFilter,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<StockReviewPageDto, InventoryError>> {
  const authz = authorize(actor, "stock.view", { unitId: filter.unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();

  const [lowThreshold, reviewStaleDays, bigChangeConfirmPct] =
    await Promise.all([
      getSetting("stock.lowThreshold", { db }),
      getSetting("stock.reviewStaleDays", { db }),
      getSetting("stock.bigChangeConfirmPct", { db }),
    ]);

  const staleCutoffMs = now.getTime() - reviewStaleDays * 24 * 60 * 60 * 1_000;
  const preset = filter.preset ?? "all";

  let includeProductIds: string[] | undefined;
  let excludeProductIds: string[] | undefined;

  if (preset !== "all") {
    // Load unit's stock_level + active reservations once to compute exact stock-based filter set
    const [unitLevels, unitReservations] = await Promise.all([
      db
        .select({
          productId: stockLevel.productId,
          onHand: stockLevel.onHand,
          countedAt: stockLevel.countedAt,
        })
        .from(stockLevel)
        .where(eq(stockLevel.unitId, filter.unitId)),
      db
        .select({
          productId: stockReservation.productId,
          reserved: sql<number>`coalesce(sum(${stockReservation.qty}), 0)::int`,
        })
        .from(stockReservation)
        .where(
          and(
            eq(stockReservation.unitId, filter.unitId),
            eq(stockReservation.status, "active"),
            gt(stockReservation.expiresAt, now),
          ),
        )
        .groupBy(stockReservation.productId),
    ]);

    const reservedMap = new Map(
      unitReservations.map((r) => [r.productId, r.reserved]),
    );

    if (preset === "out_of_stock") {
      // Missing stock_level row = onHand 0 (included!). Exclude products with available > 0.
      excludeProductIds = unitLevels
        .filter((l) => l.onHand - (reservedMap.get(l.productId) ?? 0) > 0)
        .map((l) => l.productId);
    } else if (preset === "low_stock") {
      // Products with 0 < available <= lowThreshold
      includeProductIds = unitLevels
        .filter((l) => {
          const avail = Math.max(
            0,
            l.onHand - (reservedMap.get(l.productId) ?? 0),
          );
          return avail > 0 && avail <= lowThreshold;
        })
        .map((l) => l.productId);
    } else if (preset === "stale") {
      // Missing row or countedAt IS NULL or countedAt < cutoff -> included!
      // Exclude products counted at or after cutoff.
      excludeProductIds = unitLevels
        .filter(
          (l) => l.countedAt !== null && l.countedAt.getTime() >= staleCutoffMs,
        )
        .map((l) => l.productId);
    }
  }

  const catalogRes = await listProductsForStockReview(
    actor,
    {
      query: filter.query,
      categoryId: filter.categoryId,
      includeProductIds,
      excludeProductIds,
      cursor: filter.cursor ?? null,
      limit: filter.limit ?? 50,
    },
    { db },
  );

  if (isErr(catalogRes)) {
    return err({
      code:
        catalogRes.error.code === "FORBIDDEN"
          ? "FORBIDDEN"
          : "VALIDATION_ERROR",
      message: catalogRes.error.message,
    });
  }

  const products = catalogRes.value.items;
  const productIds = products.map((p) => p.id);

  if (productIds.length === 0) {
    return ok({
      unitId: filter.unitId,
      items: [],
      nextCursor: null,
      lowThreshold,
      reviewStaleDays,
      bigChangeConfirmPct,
    });
  }

  const [levels, activeReservations] = await Promise.all([
    db
      .select()
      .from(stockLevel)
      .where(
        and(
          eq(stockLevel.unitId, filter.unitId),
          inArray(stockLevel.productId, productIds),
        ),
      ),
    db
      .select({
        productId: stockReservation.productId,
        reserved: sql<number>`coalesce(sum(${stockReservation.qty}), 0)::int`,
      })
      .from(stockReservation)
      .where(
        and(
          eq(stockReservation.unitId, filter.unitId),
          inArray(stockReservation.productId, productIds),
          eq(stockReservation.status, "active"),
          gt(stockReservation.expiresAt, now),
        ),
      )
      .groupBy(stockReservation.productId),
  ]);

  const levelByProduct = new Map(levels.map((l) => [l.productId, l]));
  const reservedByProduct = new Map(
    activeReservations.map((r) => [r.productId, r.reserved]),
  );

  const staffIds = levels
    .map((l) => l.countedBy ?? l.updatedBy)
    .filter((id): id is string => Boolean(id));
  const staffNames = await getStaffDisplayNames(staffIds, { db });

  const items: StockReviewRowDto[] = products.map((p) => {
    const level = levelByProduct.get(p.id);
    const onHand = level?.onHand ?? 0;
    const reserved = reservedByProduct.get(p.id) ?? 0;
    const available = Math.max(0, onHand - reserved);
    const countedAt = level?.countedAt ?? null;
    const countedBy = level?.countedBy ?? level?.updatedBy ?? null;
    const isStale =
      countedAt === null || countedAt.getTime() < staleCutoffMs;

    return {
      productId: p.id,
      name: p.name,
      ean: p.ean,
      sku: p.sku,
      categoryId: p.categoryId,
      categoryName: p.categoryName,
      primaryImageStorageKey: p.primaryImageStorageKey,
      primaryImageAlt: p.primaryImageAlt,
      primaryImageWidth: p.primaryImageWidth,
      primaryImageHeight: p.primaryImageHeight,
      onHand,
      reserved,
      available,
      version: level?.version ?? 0,
      countedAt: countedAt ? countedAt.toISOString() : null,
      countedBy,
      countedByName: countedBy ? (staffNames[countedBy] ?? null) : null,
      isStale,
    };
  });

  return ok({
    unitId: filter.unitId,
    items,
    nextCursor: catalogRes.value.nextCursor,
    lowThreshold,
    reviewStaleDays,
    bigChangeConfirmPct,
  });
}

/**
 * Exports the current stock review filter as a formula-injection-safe CSV string (F2-05 AC-12).
 */
export async function exportStockReviewCsv(
  actor: Actor,
  filter: Omit<StockReviewFilter, "cursor" | "limit">,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<{ filename: string; csv: string; rowCount: number }, InventoryError>> {
  const authz = authorize(actor, "stock.view", { unitId: filter.unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const allRows: StockReviewRowDto[] = [];
  let cursor: StockReviewFilter["cursor"] = null;

  // Iterate in pages of 200 (capped at 10,000 rows to bound memory)
  for (let page = 0; page < 50; page++) {
    const res = await listStockReview(
      actor,
      { ...filter, cursor, limit: 200 },
      deps,
    );
    if (isErr(res)) {
      return res;
    }
    allRows.push(...res.value.items);
    if (!res.value.nextCursor) {
      break;
    }
    cursor = res.value.nextCursor;
  }

  const csv = buildStockReviewCsv(allRows);
  const dateStamp = (deps?.clock ?? systemClock)
    .now()
    .toISOString()
    .slice(0, 10);

  return ok({
    filename: `revisao-estoque-${dateStamp}.csv`,
    csv,
    rowCount: allRows.length,
  });
}

/**
 * Checks whether a unit has at least one recorded stock review (`counted_at IS NOT NULL`)
 * for the `checkout.enabled` readiness guard (F3a-04).
 */
export async function hasUnitStockReview(
  unitId: string,
  deps?: { db?: DbExecutor },
): Promise<boolean> {
  const db = deps?.db ?? getDb();
  const rows = await db
    .select({ productId: stockLevel.productId })
    .from(stockLevel)
    .where(
      and(eq(stockLevel.unitId, unitId), isNotNull(stockLevel.countedAt)),
    )
    .limit(1);

  return rows.length > 0;
}

/**
 * Checks whether there is at least one active, non-expired stock reservation
 * for a given reference (e.g. an order awaiting payment, F3b-01).
 */
export async function hasActiveReservation(
  referenceType: string,
  referenceId: string,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<boolean> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const rows = await db
    .select({ id: stockReservation.id })
    .from(stockReservation)
    .where(
      and(
        eq(stockReservation.referenceType, referenceType),
        eq(stockReservation.referenceId, referenceId),
        eq(stockReservation.status, "active"),
        gt(stockReservation.expiresAt, now),
      ),
    )
    .limit(1);

  return rows.length > 0;
}
