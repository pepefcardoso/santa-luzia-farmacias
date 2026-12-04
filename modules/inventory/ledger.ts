import "server-only";
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { invalidateTags } from "@/lib/cache-tags";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import {
  MAX_STOCK_ON_HAND,
  type CommitShortfallItem,
  type InsufficientStockItem,
  type InventoryError,
  type StockReservationDto,
  type StockWarning,
} from "./dto";
import {
  stockLevel,
  stockMovement,
  stockReservation,
  type StockMovementReason,
} from "./schema";

export interface ApplyStockInput {
  unitId: string;
  productId: string;
  newOnHand?: number;
  delta?: number;
  expectedVersion?: number;
  reason: StockMovementReason;
  referenceType?: string | null;
  referenceId?: string | null;
  actorId?: string | null;
  note?: string | null;
  now?: Date;
}

const newOnHandValueSchema = z
  .number()
  .int("A quantidade deve ser um número inteiro.")
  .min(0, "O estoque não pode ser negativo.")
  .max(MAX_STOCK_ON_HAND, `O estoque não pode exceder ${MAX_STOCK_ON_HAND}.`);

const deltaValueSchema = z
  .number()
  .int("O delta de estoque deve ser um número inteiro.")
  .min(-MAX_STOCK_ON_HAND, `Variação mínima permitida é -${MAX_STOCK_ON_HAND}.`)
  .max(MAX_STOCK_ON_HAND, `Variação máxima permitida é ${MAX_STOCK_ON_HAND}.`);

export interface ApplyStockResult {
  unitId: string;
  productId: string;
  before: number;
  after: number;
  delta: number;
  version: number;
  movementId: string;
  warnings: StockWarning[];
}

export interface CommitReservationResult {
  applied: ApplyStockResult[];
  shortfall: CommitShortfallItem[];
}

/**
 * Single authoritative writer for `stock_level` and `stock_movement` (ADR-008, AGENTS.md Invariant 4).
 * Missing row = stock 0, version 0 (`INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE`).
 */
export async function applyStock(
  exec: DbExecutor,
  input: ApplyStockInput,
): Promise<Result<ApplyStockResult, InventoryError>> {
  const hasNewOnHand = input.newOnHand !== undefined;
  const hasDelta = input.delta !== undefined;

  if (hasNewOnHand === hasDelta) {
    return err({
      code: "VALIDATION_ERROR",
      message: "Informe exatamente um entre newOnHand ou delta.",
    });
  }

  if (hasNewOnHand) {
    const parsedOnHand = newOnHandValueSchema.safeParse(input.newOnHand);
    if (!parsedOnHand.success) {
      const isNegative =
        typeof input.newOnHand === "number" && input.newOnHand < 0;
      return err({
        code: isNegative ? "NEGATIVE_STOCK" : "VALIDATION_ERROR",
        message:
          parsedOnHand.error.issues[0]?.message ?? "Quantidade inválida.",
      });
    }
  }

  if (hasDelta) {
    const parsedDelta = deltaValueSchema.safeParse(input.delta);
    if (!parsedDelta.success) {
      return err({
        code: "VALIDATION_ERROR",
        message:
          parsedDelta.error.issues[0]?.message ?? "Delta de estoque inválido.",
      });
    }
  }

  const now = input.now ?? systemClock.now();

  // Ensure row exists with on_hand = 0, version = 0 before acquiring row lock (AC-13)
  await exec
    .insert(stockLevel)
    .values({
      unitId: input.unitId,
      productId: input.productId,
      onHand: 0,
      version: 0,
      updatedAt: now,
    })
    .onConflictDoNothing({
      target: [stockLevel.unitId, stockLevel.productId],
    });

  const [current] = await exec
    .select()
    .from(stockLevel)
    .where(
      and(
        eq(stockLevel.unitId, input.unitId),
        eq(stockLevel.productId, input.productId),
      ),
    )
    .for("update")
    .limit(1);

  if (!current) {
    return err({
      code: "NOT_FOUND",
      message: "Registro de estoque não encontrado.",
    });
  }

  if (
    input.expectedVersion !== undefined &&
    current.version !== input.expectedVersion
  ) {
    return err({
      code: "VERSION_CONFLICT",
      message: `O estoque foi alterado por outro usuário (valor atual: ${current.onHand}). Recarregue e tente novamente.`,
      currentOnHand: current.onHand,
      currentVersion: current.version,
    });
  }

  const before = current.onHand;
  const after = hasNewOnHand ? input.newOnHand! : before + input.delta!;
  const delta = after - before;

  if (after < 0) {
    return err({
      code: "NEGATIVE_STOCK",
      message: "Operação resultaria em estoque negativo.",
      currentOnHand: before,
      currentVersion: current.version,
    });
  }

  if (after > MAX_STOCK_ON_HAND) {
    return err({
      code: "VALIDATION_ERROR",
      message: `O estoque não pode exceder ${MAX_STOCK_ON_HAND}.`,
      currentOnHand: before,
      currentVersion: current.version,
    });
  }

  const nextVersion = current.version + 1;

  await exec
    .update(stockLevel)
    .set({
      onHand: after,
      version: nextVersion,
      countedAt: now,
      countedBy: input.actorId ?? null,
      updatedBy: input.actorId ?? null,
      updatedAt: now,
    })
    .where(
      and(
        eq(stockLevel.unitId, input.unitId),
        eq(stockLevel.productId, input.productId),
      ),
    );

  const [movement] = await exec
    .insert(stockMovement)
    .values({
      unitId: input.unitId,
      productId: input.productId,
      delta,
      before,
      after,
      reason: input.reason,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      actorId: input.actorId ?? null,
      note: input.note ?? null,
      createdAt: now,
    })
    .returning({ id: stockMovement.id });

  if (!movement) {
    throw new Error("Failed to insert stock_movement");
  }

  // Physical count wins even below reserved qty; warn caller if active reserved > after (F2-04 AC-15)
  const [reservedRow] = await exec
    .select({
      total: sql<number>`coalesce(sum(${stockReservation.qty}), 0)::int`,
    })
    .from(stockReservation)
    .where(
      and(
        eq(stockReservation.unitId, input.unitId),
        eq(stockReservation.productId, input.productId),
        eq(stockReservation.status, "active"),
        gt(stockReservation.expiresAt, now),
      ),
    );

  const reservedQty = reservedRow?.total ?? 0;
  const warnings: StockWarning[] =
    reservedQty > after
      ? [{ code: "reserved_exceeds_on_hand", reservedQty }]
      : [];

  invalidateTags([`availability:${input.unitId}`]);

  return ok({
    unitId: input.unitId,
    productId: input.productId,
    before,
    after,
    delta,
    version: nextVersion,
    movementId: movement.id,
    warnings,
  });
}

/**
 * Applies multiple stock changes in deterministic `(unitId, productId)` lock order to avoid deadlocks.
 */
export async function applyStockBatch(
  exec: DbExecutor,
  inputs: readonly ApplyStockInput[],
): Promise<Result<ApplyStockResult[], InventoryError>> {
  const sorted = [...inputs].sort((a, b) => {
    const u = a.unitId.localeCompare(b.unitId);
    return u !== 0 ? u : a.productId.localeCompare(b.productId);
  });

  const results: ApplyStockResult[] = [];
  for (const item of sorted) {
    const res = await applyStock(exec, item);
    if (isErr(res)) {
      return res;
    }
    results.push(res.value);
  }
  return ok(results);
}

export interface ReserveLine {
  productId: string;
  qty: number;
}

export interface ReserveStockInput {
  unitId: string;
  referenceType: string;
  referenceId: string;
  lines: readonly ReserveLine[];
  expiresAt: Date;
  now?: Date;
}

/**
 * Reserves stock for an order/reference with deterministic `product_id` lock ordering (AC-3, AC-10).
 * - Missing `stock_level` row is treated as 0 balance (fails with `INSUFFICIENT_STOCK`).
 * - Expired active reservations (`expires_at <= now`) are ignored (AC-11).
 * - Ignores storefront safety margin (staff/order reservations use exact `on_hand - active_reserved`).
 */
export async function reserve(
  exec: DbExecutor,
  input: ReserveStockInput,
): Promise<Result<StockReservationDto[], InventoryError>> {
  if (input.lines.length === 0) {
    return err({
      code: "VALIDATION_ERROR",
      message: "Informe pelo menos um item para reservar.",
    });
  }

  // Merge duplicate productIds and validate positive integer qty
  const qtyByProduct = new Map<string, number>();
  for (const line of input.lines) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) {
      return err({
        code: "VALIDATION_ERROR",
        message: "A quantidade reservada deve ser um inteiro positivo.",
      });
    }
    qtyByProduct.set(
      line.productId,
      (qtyByProduct.get(line.productId) ?? 0) + line.qty,
    );
  }

  const now = input.now ?? systemClock.now();
  if (input.expiresAt.getTime() <= now.getTime()) {
    return err({
      code: "VALIDATION_ERROR",
      message: "A data de expiração da reserva deve estar no futuro.",
    });
  }

  // Deterministic lock ordering by productId prevents deadlocks across multi-line reservations (AC-10)
  const orderedProductIds = Array.from(qtyByProduct.keys()).sort((a, b) =>
    a.localeCompare(b),
  );

  const insufficient: InsufficientStockItem[] = [];

  for (const productId of orderedProductIds) {
    const requested = qtyByProduct.get(productId)!;

    const [levelRow] = await exec
      .select({ onHand: stockLevel.onHand })
      .from(stockLevel)
      .where(
        and(
          eq(stockLevel.unitId, input.unitId),
          eq(stockLevel.productId, productId),
        ),
      )
      .for("update")
      .limit(1);

    if (!levelRow) {
      insufficient.push({ productId, requested, available: 0 });
      continue;
    }

    const [reservedRow] = await exec
      .select({
        total: sql<number>`coalesce(sum(${stockReservation.qty}), 0)::int`,
      })
      .from(stockReservation)
      .where(
        and(
          eq(stockReservation.unitId, input.unitId),
          eq(stockReservation.productId, productId),
          eq(stockReservation.status, "active"),
          gt(stockReservation.expiresAt, now),
        ),
      );

    const activeReserved = reservedRow?.total ?? 0;
    const available = Math.max(0, levelRow.onHand - activeReserved);

    if (available < requested) {
      insufficient.push({ productId, requested, available });
    }
  }

  if (insufficient.length > 0) {
    return err({
      code: "INSUFFICIENT_STOCK",
      message: "Sem saldo suficiente para um ou mais itens solicitados.",
      insufficient,
    });
  }

  const created: StockReservationDto[] = [];
  for (const productId of orderedProductIds) {
    const qty = qtyByProduct.get(productId)!;
    const [row] = await exec
      .insert(stockReservation)
      .values({
        unitId: input.unitId,
        productId,
        qty,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        status: "active",
        expiresAt: input.expiresAt,
        createdAt: now,
      })
      .returning();

    if (!row) {
      throw new Error("Failed to insert stock_reservation");
    }

    created.push({
      id: row.id,
      unitId: row.unitId,
      productId: row.productId,
      qty: row.qty,
      referenceType: row.referenceType,
      referenceId: row.referenceId,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    });
  }

  return ok(created);
}

/**
 * Releases all active reservations for a reference without modifying `on_hand` (AC-4).
 */
export async function releaseReservation(
  exec: DbExecutor,
  input: { referenceType: string; referenceId: string; now?: Date },
): Promise<Result<{ releasedCount: number }, InventoryError>> {
  const now = input.now ?? systemClock.now();
  const updated = await exec
    .update(stockReservation)
    .set({ status: "released", closedAt: now })
    .where(
      and(
        eq(stockReservation.referenceType, input.referenceType),
        eq(stockReservation.referenceId, input.referenceId),
        eq(stockReservation.status, "active"),
      ),
    )
    .returning({ id: stockReservation.id, unitId: stockReservation.unitId });

  if (updated.length > 0) {
    invalidateTags(updated.map((u) => `availability:${u.unitId}`));
  }

  return ok({ releasedCount: updated.length });
}

/**
 * Commits active reservations: decrements `on_hand` via `ORDER_PICKED` movement and marks `committed` (AC-4).
 * Never fails due to low `on_hand` (physical stock wins): if `on_hand < qty`, clamps to `0`, records
 * `delta = -before` with `note = 'shortfall:<missing>'`, and returns `{ applied, shortfall }` (AC-14).
 * Still fails if the reservation is expired, closed, or missing (AC-11).
 */
export async function commitReservation(
  exec: DbExecutor,
  input: {
    referenceType: string;
    referenceId: string;
    actorId?: string | null;
    note?: string | null;
    now?: Date;
  },
): Promise<Result<CommitReservationResult, InventoryError>> {
  const now = input.now ?? systemClock.now();

  const activeRows = await exec
    .select()
    .from(stockReservation)
    .where(
      and(
        eq(stockReservation.referenceType, input.referenceType),
        eq(stockReservation.referenceId, input.referenceId),
        eq(stockReservation.status, "active"),
      ),
    )
    .orderBy(asc(stockReservation.productId))
    .for("update");

  if (activeRows.length === 0) {
    return err({
      code: "RESERVATION_NOT_FOUND",
      message: "Nenhuma reserva ativa encontrada para confirmar.",
    });
  }

  if (activeRows.some((row) => row.expiresAt.getTime() <= now.getTime())) {
    return err({
      code: "RESERVATION_EXPIRED",
      message: "Reserva vencida não pode ser confirmada.",
    });
  }

  const applied: ApplyStockResult[] = [];
  const shortfall: CommitShortfallItem[] = [];

  for (const row of activeRows) {
    // Ensure stock_level row exists & lock it in deterministic product_id order
    await exec
      .insert(stockLevel)
      .values({
        unitId: row.unitId,
        productId: row.productId,
        onHand: 0,
        version: 0,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [stockLevel.unitId, stockLevel.productId],
      });

    const [levelRow] = await exec
      .select({ onHand: stockLevel.onHand })
      .from(stockLevel)
      .where(
        and(
          eq(stockLevel.unitId, row.unitId),
          eq(stockLevel.productId, row.productId),
        ),
      )
      .for("update")
      .limit(1);

    const currentOnHand = levelRow?.onHand ?? 0;
    const actualDeduct = Math.min(currentOnHand, row.qty);
    const missing = row.qty - actualDeduct;

    if (missing > 0) {
      shortfall.push({ productId: row.productId, missing });
    }

    const res = await applyStock(exec, {
      unitId: row.unitId,
      productId: row.productId,
      delta: -actualDeduct,
      reason: "ORDER_PICKED",
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      actorId: input.actorId ?? null,
      note: missing > 0 ? `shortfall:${missing}` : (input.note ?? null),
      now,
    });
    if (isErr(res)) {
      return res;
    }
    applied.push(res.value);

    await exec
      .update(stockReservation)
      .set({ status: "committed", closedAt: now })
      .where(eq(stockReservation.id, row.id));
  }

  return ok({ applied, shortfall });
}

/**
 * Adjusts active reservations by ONLY reducing quantities (can go to 0 / released).
 * Never increases quantities or adds new products (AC-12, used by order revision in F3a-01).
 */
export async function adjustReservation(
  exec: DbExecutor,
  input: {
    referenceType: string;
    referenceId: string;
    lines: ReadonlyArray<{ productId: string; qty: number }>;
    now?: Date;
  },
): Promise<Result<{ adjustedCount: number; releasedCount: number }, InventoryError>> {
  if (input.lines.length === 0) {
    return ok({ adjustedCount: 0, releasedCount: 0 });
  }

  const now = input.now ?? systemClock.now();
  const activeRows = await exec
    .select()
    .from(stockReservation)
    .where(
      and(
        eq(stockReservation.referenceType, input.referenceType),
        eq(stockReservation.referenceId, input.referenceId),
        eq(stockReservation.status, "active"),
      ),
    )
    .orderBy(asc(stockReservation.productId))
    .for("update");

  if (activeRows.length === 0) {
    return err({
      code: "RESERVATION_NOT_FOUND",
      message: "Nenhuma reserva ativa encontrada para ajustar.",
    });
  }

  if (activeRows.some((row) => row.expiresAt.getTime() <= now.getTime())) {
    return err({
      code: "RESERVATION_EXPIRED",
      message: "Reserva vencida não pode ser ajustada.",
    });
  }

  const byProduct = new Map(activeRows.map((row) => [row.productId, row]));
  const orderedLines = [...input.lines].sort((a, b) =>
    a.productId.localeCompare(b.productId),
  );

  for (const line of orderedLines) {
    if (!Number.isInteger(line.qty) || line.qty < 0) {
      return err({
        code: "INVALID_ADJUSTMENT",
        message: "A nova quantidade deve ser um inteiro maior ou igual a zero.",
      });
    }
    const existing = byProduct.get(line.productId);
    if (!existing) {
      return err({
        code: "INVALID_ADJUSTMENT",
        message:
          "Não é permitido adicionar novos produtos em uma reserva existente.",
      });
    }
    if (line.qty > existing.qty) {
      return err({
        code: "INVALID_ADJUSTMENT",
        message:
          "Ajuste de reserva permite apenas reduzir quantidades, nunca aumentar.",
      });
    }
  }

  let adjustedCount = 0;
  let releasedCount = 0;

  for (const line of orderedLines) {
    const existing = byProduct.get(line.productId)!;
    if (line.qty === existing.qty) {
      continue;
    }

    // Lock stock_level in deterministic productId order to keep lock hierarchy consistent
    await exec
      .select({ onHand: stockLevel.onHand })
      .from(stockLevel)
      .where(
        and(
          eq(stockLevel.unitId, existing.unitId),
          eq(stockLevel.productId, existing.productId),
        ),
      )
      .for("update")
      .limit(1);

    if (line.qty === 0) {
      await exec
        .update(stockReservation)
        .set({ status: "released", closedAt: now })
        .where(eq(stockReservation.id, existing.id));
      releasedCount += 1;
    } else {
      await exec
        .update(stockReservation)
        .set({ qty: line.qty })
        .where(eq(stockReservation.id, existing.id));
      adjustedCount += 1;
    }
  }

  return ok({ adjustedCount, releasedCount });
}

/**
 * Releases all expired active reservations (`expires_at <= now`) (AC-5).
 */
export async function expireReservations(
  exec: DbExecutor,
  nowOrClock?: Date | Clock,
): Promise<{ expiredCount: number }> {
  const now =
    nowOrClock instanceof Date
      ? nowOrClock
      : (nowOrClock ?? systemClock).now();

  const expired = await exec
    .update(stockReservation)
    .set({ status: "released", closedAt: now })
    .where(
      and(
        eq(stockReservation.status, "active"),
        lte(stockReservation.expiresAt, now),
      ),
    )
    .returning({ id: stockReservation.id });

  return { expiredCount: expired.length };
}

/**
 * Extends `expires_at` on all active reservations for a reference (e.g., when an order
 * moves to `PREPARING` or `PAID`, F3a-01 AC-16) so `expireReservations` will not release it.
 */
export async function extendReservation(
  exec: DbExecutor,
  input: {
    referenceType: string;
    referenceId: string;
    expiresAt: Date;
  },
): Promise<{ updatedCount: number }> {
  const updated = await exec
    .update(stockReservation)
    .set({ expiresAt: input.expiresAt })
    .where(
      and(
        eq(stockReservation.referenceType, input.referenceType),
        eq(stockReservation.referenceId, input.referenceId),
        eq(stockReservation.status, "active"),
      ),
    )
    .returning({ id: stockReservation.id });

  return { updatedCount: updated.length };
}

/**
 * Marks products as physically counted ("Conferido") without changing `on_hand`
 * and WITHOUT creating any `stock_movement` row (F2-05 AC-11).
 * Products without an existing `stock_level` row receive one with `on_hand = 0`.
 */
export async function markCounted(
  exec: DbExecutor,
  input: {
    unitId: string;
    productIds: readonly string[];
    actorId: string | null;
    now?: Date;
  },
): Promise<{ countedCount: number }> {
  const orderedIds = Array.from(new Set(input.productIds)).sort((a, b) =>
    a.localeCompare(b),
  );
  if (orderedIds.length === 0) {
    return { countedCount: 0 };
  }

  const now = input.now ?? systemClock.now();

  for (const productId of orderedIds) {
    await exec
      .insert(stockLevel)
      .values({
        unitId: input.unitId,
        productId,
        onHand: 0,
        version: 0,
        countedAt: now,
        countedBy: input.actorId,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [stockLevel.unitId, stockLevel.productId],
      });

    await exec
      .update(stockLevel)
      .set({
        countedAt: now,
        countedBy: input.actorId,
        updatedAt: now,
      })
      .where(
        and(
          eq(stockLevel.unitId, input.unitId),
          eq(stockLevel.productId, productId),
        ),
      );
  }

  return { countedCount: orderedIds.length };
}
