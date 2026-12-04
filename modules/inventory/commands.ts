import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { authorize, type Actor } from "@/modules/identity/queries";
import { getSetting } from "@/modules/settings/queries";
import {
  isBigStockDrop,
  MAX_REVIEW_BATCH_SIZE,
  MAX_STOCK_ON_HAND,
  setUnitProductStockInputSchema,
  type InventoryError,
  type SaveStockReviewInput,
  type SaveStockReviewLineResult,
  type SaveStockReviewResult,
  type SetUnitProductStockInput,
} from "./dto";
import {
  applyStock,
  markCounted,
  type ApplyStockResult,
} from "./ledger";
import { stockLevel } from "./schema";

/**
 * Authorized staff command to set a product's stock level in a specific unit (F2-04).
 * Enforces `stock.edit` for `unitId` (AC-7 IDOR), routes through `applyStock()`, and records `audit_log`.
 */
export async function setUnitProductStock(
  actor: Actor,
  rawInput: SetUnitProductStockInput,
  deps?: { db?: AppDatabase; clock?: Clock },
): Promise<Result<ApplyStockResult, InventoryError>> {
  const parsed = setUnitProductStockInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados de estoque inválidos.",
    });
  }

  const input = parsed.data;
  const authz = authorize(actor, "stock.edit", { unitId: input.unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  return db.transaction(async (tx) => {
    const applied = await applyStock(tx, {
      unitId: input.unitId,
      productId: input.productId,
      newOnHand: input.newOnHand,
      expectedVersion: input.expectedVersion,
      reason: input.reason,
      actorId,
      note: input.note,
      now,
    });

    if (isErr(applied)) {
      return applied;
    }

    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "stock.edit",
      entityType: "stock_level",
      entityId: `${input.unitId}:${input.productId}`,
      unitId: input.unitId,
      payload: {
        productId: input.productId,
        before: applied.value.before,
        after: applied.value.after,
        delta: applied.value.delta,
        reason: input.reason,
        version: applied.value.version,
      },
    });

    return ok(applied.value);
  });
}

const REVIEW_SAVE_RATE_LIMIT = {
  limit: 30,
  windowSeconds: 60,
} as const;

const reviewLineSchema = z.object({
  productId: z.uuid("Produto inválido."),
  newOnHand: z
    .number({ message: "Informe um número inteiro." })
    .int("A quantidade deve ser um número inteiro.")
    .min(0, "O estoque não pode ser negativo.")
    .max(MAX_STOCK_ON_HAND, `Quantidade máxima permitida é ${MAX_STOCK_ON_HAND}.`),
  loadedVersion: z.number().int().min(0),
});

/**
 * Batch stock review saver (F2-05):
 * - Enforces unit authorization (`stock.edit`) and per-actor rate limit (30/min)
 * - Enforces batch size <= 200 lines per call
 * - Validates every line BEFORE opening the transaction (invalid lines never abort valid ones, AC-5/AC-10)
 * - Locks rows in deterministic `productId` order, compares `version` & big-drop threshold by comparison (never SQL exception)
 * - Marks unchanged `reviewed` products via `markCounted` without creating movements (AC-11)
 */
export async function saveStockReview(
  actor: Actor,
  rawInput: SaveStockReviewInput,
  deps?: { db?: AppDatabase; clock?: Clock },
): Promise<Result<SaveStockReviewResult, InventoryError>> {
  const unitParsed = z.uuid("Unidade inválida.").safeParse(rawInput.unitId);
  if (!unitParsed.success) {
    return err({ code: "VALIDATION_ERROR", message: "Unidade inválida." });
  }
  const unitId = unitParsed.data;

  const authz = authorize(actor, "stock.edit", { unitId });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const rawChanges = Array.isArray(rawInput.changes) ? rawInput.changes : [];
  const rawReviewed = Array.isArray(rawInput.reviewed) ? rawInput.reviewed : [];
  const rawConfirmedBig = Array.isArray(rawInput.confirmedBig)
    ? rawInput.confirmedBig
    : [];

  if (
    rawChanges.length > MAX_REVIEW_BATCH_SIZE ||
    rawReviewed.length > MAX_REVIEW_BATCH_SIZE
  ) {
    return err({
      code: "VALIDATION_ERROR",
      message: `Cada lote pode conter no máximo ${MAX_REVIEW_BATCH_SIZE} linhas.`,
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const rl = await consume(
    `stock_review_save:${actorId ?? "anon"}`,
    REVIEW_SAVE_RATE_LIMIT,
    { db, clock },
  );
  if (!rl.allowed) {
    return err({
      code: "FORBIDDEN",
      message:
        "Muitos salvamentos em sequência. Aguarde alguns segundos e tente novamente.",
    });
  }

  // Validate ALL lines BEFORE opening the DB transaction so invalid lines never abort valid ones (AC-5, AC-10)
  const lineResults: SaveStockReviewLineResult[] = [];
  const validChangesByProduct = new Map<
    string,
    { productId: string; newOnHand: number; loadedVersion: number }
  >();

  for (const item of rawChanges) {
    const parsedLine = reviewLineSchema.safeParse(item);
    if (!parsedLine.success) {
      lineResults.push({
        productId: String(item?.productId ?? ""),
        status: "error",
        code: "VALIDATION_ERROR",
        message:
          parsedLine.error.issues[0]?.message ?? "Valor de estoque inválido.",
      });
      continue;
    }
    validChangesByProduct.set(parsedLine.data.productId, parsedLine.data);
  }

  const confirmedBigSet = new Set(
    rawConfirmedBig.filter((id) => z.uuid().safeParse(id).success),
  );
  const validReviewedIds = rawReviewed.filter(
    (id) =>
      z.uuid().safeParse(id).success && !validChangesByProduct.has(id),
  );

  // Deterministic ordering by productId before locking (prevents deadlocks with concurrent reservations)
  const orderedChanges = Array.from(validChangesByProduct.values()).sort(
    (a, b) => a.productId.localeCompare(b.productId),
  );

  const bigChangeConfirmPct = await getSetting("stock.bigChangeConfirmPct", {
    db,
    fresh: true,
  });

  const countedProductIds: string[] = [];

  await db.transaction(async (tx) => {
    for (const change of orderedChanges) {
      // Check current row first by comparison (no SQL error) for big-drop confirmation
      const [currentRow] = await tx
        .select({
          onHand: stockLevel.onHand,
          version: stockLevel.version,
        })
        .from(stockLevel)
        .where(
          and(
            eq(stockLevel.unitId, unitId),
            eq(stockLevel.productId, change.productId),
          ),
        )
        .for("update")
        .limit(1);

      const currentOnHand = currentRow?.onHand ?? 0;
      const currentVersion = currentRow?.version ?? 0;

      if (currentVersion !== change.loadedVersion) {
        lineResults.push({
          productId: change.productId,
          status: "conflict",
          currentOnHand,
          currentVersion,
          message: `Alterado por outro usuário (atual: ${currentOnHand}).`,
        });
        continue;
      }

      if (
        isBigStockDrop({
          before: currentOnHand,
          after: change.newOnHand,
          bigChangeConfirmPct,
        }) &&
        !confirmedBigSet.has(change.productId)
      ) {
        lineResults.push({
          productId: change.productId,
          status: "error",
          code: "BIG_CHANGE_CONFIRMATION_REQUIRED",
          message: `Queda acentuada (${currentOnHand} → ${change.newOnHand}) exige confirmação explícita.`,
        });
        continue;
      }

      const applied = await applyStock(tx, {
        unitId,
        productId: change.productId,
        newOnHand: change.newOnHand,
        expectedVersion: change.loadedVersion,
        reason: "REVIEW_PAGE",
        actorId,
        now,
      });

      if (isErr(applied)) {
        if (applied.error.code === "VERSION_CONFLICT") {
          lineResults.push({
            productId: change.productId,
            status: "conflict",
            currentOnHand: applied.error.currentOnHand ?? currentOnHand,
            currentVersion: applied.error.currentVersion ?? currentVersion,
            message: applied.error.message,
          });
        } else {
          lineResults.push({
            productId: change.productId,
            status: "error",
            code:
              applied.error.code === "NEGATIVE_STOCK"
                ? "NEGATIVE_STOCK"
                : applied.error.code === "NOT_FOUND"
                  ? "NOT_FOUND"
                  : "VALIDATION_ERROR",
            message: applied.error.message,
          });
        }
        continue;
      }

      lineResults.push({
        productId: change.productId,
        status: "ok",
        before: applied.value.before,
        after: applied.value.after,
        version: applied.value.version,
        warnings: applied.value.warnings,
      });
    }

    if (validReviewedIds.length > 0) {
      await markCounted(tx, {
        unitId,
        productIds: validReviewedIds,
        actorId,
        now,
      });
      countedProductIds.push(...Array.from(new Set(validReviewedIds)));
    }

    const okCount = lineResults.filter((r) => r.status === "ok").length;
    const conflictCount = lineResults.filter(
      (r) => r.status === "conflict",
    ).length;
    const errorCount = lineResults.filter((r) => r.status === "error").length;

    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "stock.review_batch",
      entityType: "stock_level",
      entityId: unitId,
      unitId,
      payload: {
        okCount,
        conflictCount,
        errorCount,
        countedCount: countedProductIds.length,
      },
    });
  });

  const okCount = lineResults.filter((r) => r.status === "ok").length;
  const conflictCount = lineResults.filter(
    (r) => r.status === "conflict",
  ).length;
  const errorCount = lineResults.filter((r) => r.status === "error").length;

  return ok({
    unitId,
    results: lineResults,
    countedProductIds,
    okCount,
    conflictCount,
    errorCount,
  });
}

export {
  adjustReservation,
  applyStock,
  applyStockBatch,
  commitReservation,
  expireReservations,
  extendReservation,
  markCounted,
  releaseReservation,
  reserve,
  type ApplyStockInput,
  type ApplyStockResult,
  type CommitReservationResult,
  type ReserveLine,
  type ReserveStockInput,
} from "./ledger";
