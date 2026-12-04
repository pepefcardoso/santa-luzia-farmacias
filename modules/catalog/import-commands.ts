import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { invalidateTags } from "@/lib/cache-tags";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { authorize, type Actor } from "@/modules/identity/queries";
import { applyStockBatch, type ApplyStockInput } from "@/modules/inventory/commands";
import { MAX_STOCK_ON_HAND } from "@/modules/inventory/dto";
import { setSetting } from "@/modules/settings/commands";
import type { CatalogError, ProductDto } from "./dto";
import {
  importMappingPayloadSchema,
  quarantineDecisionInputSchema,
  type ImportBatchDto,
  type ImportBatchStats,
  type ImportMappingPayload,
} from "./import-dto";
import {
  detectPriceColumnFormat,
  ImportValidationError,
  parseCsvBuffer,
  parsePriceTextToCents,
} from "./import-parser";
import { resolveUploadsDir } from "./media";
import { scanText } from "./medicine-signals";
import { getProductById } from "./queries";
import { isValidGtin, normalizeGtin, slugify } from "./rules";
import { brand, category, importBatch, importRow, product } from "./schema";

const IMPORT_APPLY_ADVISORY_LOCK_KEY = 7206001;
const IGNORE_CATEGORY_SENTINEL = "__IGNORE__";

function mapBatchRow(row: typeof importBatch.$inferSelect): ImportBatchDto {
  return {
    id: row.id,
    fileHash: row.fileHash,
    filename: row.filename,
    encoding: row.encoding,
    delimiter: row.delimiter,
    headers: row.headers,
    status: row.status,
    mapping: (row.mapping ?? {}) as Partial<ImportMappingPayload>,
    stats: (row.stats ?? {}) as Partial<ImportBatchStats>,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
  };
}

function getActorMeta(actor: Actor): { id: string | null; role: string } {
  return {
    id: actor.realm === "staff" ? actor.id : null,
    role: actor.realm === "staff" ? actor.role : actor.realm,
  };
}

function tempImportFilePath(batchId: string, uploadsDir?: string): string {
  return join(resolveUploadsDir(uploadsDir), ".imports", `${batchId}.csv`);
}

export interface ImportCommandDeps {
  db?: AppDatabase;
  uploadsDir?: string;
  clock?: Clock;
  onCacheInvalidate?: () => void;
}

/**
 * Step 1 of CSV import wizard: validates size/row count, detects encoding & delimiter,
 * creates `import_batch` (`status = 'uploaded'`), and stages the raw file transiently
 * (never storing unmapped columns in `import_row.raw`, F2-06 AC-18/AC-19).
 */
export async function uploadImportCsv(
  actor: Actor,
  input: { filename: string; buffer: Buffer },
  deps?: ImportCommandDeps,
): Promise<
  Result<
    {
      batch: ImportBatchDto;
      sampleRows: Array<Record<string, string>>;
      distinctValuesByColumn: Record<string, string[]>;
    },
    CatalogError
  >
> {
  const authz = authorize(actor, "catalog.import_csv");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  let parsed;
  try {
    parsed = parseCsvBuffer(input.buffer);
  } catch (error) {
    if (error instanceof ImportValidationError) {
      return err({ code: "VALIDATION_ERROR", message: error.message });
    }
    throw error;
  }

  const fileHash = createHash("sha256").update(input.buffer).digest("hex");
  const safeName = basename(input.filename || "import.csv").slice(0, 160);
  const db = deps?.db ?? getDb();
  const actorMeta = getActorMeta(actor);

  const [created] = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(importBatch)
      .values({
        fileHash,
        filename: safeName,
        encoding: parsed.encoding,
        delimiter: parsed.delimiter,
        headers: parsed.headers,
        status: "uploaded",
        mapping: {},
        stats: { totalRows: parsed.rows.length },
        createdBy: actorMeta.id,
      })
      .returning();

    const row = rows[0];
    if (row) {
      await recordAudit(tx, {
        actor: actorMeta,
        action: "catalog.import_upload",
        entityType: "import_batch",
        entityId: row.id,
        payload: {
          fileHash,
          totalRows: parsed.rows.length,
          encoding: parsed.encoding,
        },
      });
    }
    return rows;
  });

  if (!created) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível criar o lote de importação.",
    });
  }

  // Stage file transiently until column mapping extracts ONLY mapped columns
  const stagePath = tempImportFilePath(created.id, deps?.uploadsDir);
  await mkdir(join(resolveUploadsDir(deps?.uploadsDir), ".imports"), {
    recursive: true,
  });
  await writeFile(stagePath, input.buffer, { mode: 0o600 });

  // Collect up to 200 distinct values per column for the category-mapping step
  const distinctValuesByColumn: Record<string, string[]> = {};
  for (const h of parsed.headers) {
    const set = new Set<string>();
    for (const r of parsed.rows) {
      const v = r.record[h];
      if (v) {
        set.add(v);
        if (set.size >= 200) break;
      }
    }
    distinctValuesByColumn[h] = Array.from(set).sort((a, b) =>
      a.localeCompare(b, "pt-BR"),
    );
  }

  return ok({
    batch: mapBatchRow(created),
    sampleRows: parsed.rows.slice(0, 5).map((r) => r.record),
    distinctValuesByColumn,
  });
}

interface NormalizedImportRow {
  action: "create" | "update" | "unchanged";
  targetProductId: string | null;
  targetUpdatedAt: string | null;
  name: string;
  description: string;
  categoryId: string;
  brandName: string | null;
  ean: string | null;
  sku: string | null;
  trierCode: number | null;
  priceCents: number;
  bigPriceWarning: boolean;
  quarantineReason: string | null;
  stockByUnit: Record<string, number>;
}

/**
 * Steps 2 & 3 of CSV import wizard: persists minimized mapped columns into `import_row.raw`
 * (never storing unmapped columns, AC-18), validates all rows in memory against existing
 * catalog products, and advances batch to `status = 'validated'`.
 */
export async function mapAndValidateImportBatch(
  actor: Actor,
  rawInput: { batchId: string; mapping: ImportMappingPayload },
  deps?: ImportCommandDeps,
): Promise<Result<{ batch: ImportBatchDto; stats: ImportBatchStats }, CatalogError>> {
  const authz = authorize(actor, "catalog.import_csv");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsedMapping = importMappingPayloadSchema.safeParse(rawInput.mapping);
  if (!parsedMapping.success) {
    return err({
      code: "VALIDATION_ERROR",
      message:
        parsedMapping.error.issues[0]?.message ?? "Mapeamento de colunas inválido.",
    });
  }

  const mapping = parsedMapping.data;

  // AC-15: If importing stock, actor MUST have `stock.edit` on EVERY mapped unit
  if (mapping.options.importStock) {
    const unitIds = Object.keys(mapping.columns.stockByUnit);
    if (unitIds.length === 0) {
      return err({
        code: "VALIDATION_ERROR",
        message: "Mapeie pelo menos uma coluna de estoque por unidade.",
      });
    }
    for (const unitId of unitIds) {
      const unitAuthz = authorize(actor, "stock.edit", { unitId });
      if (isErr(unitAuthz)) {
        return err({
          code: "FORBIDDEN",
          message:
            "Você não tem permissão para importar estoque para uma das unidades selecionadas.",
        });
      }
    }
  }

  const db = deps?.db ?? getDb();
  const [batchRow] = await db
    .select()
    .from(importBatch)
    .where(eq(importBatch.id, rawInput.batchId))
    .limit(1);

  if (!batchRow) {
    return err({
      code: "NOT_FOUND",
      message: "Lote de importação não encontrado.",
    });
  }

  if (batchRow.status === "applied") {
    return err({
      code: "CONFLICT",
      message: "Este lote já foi aplicado e não pode ser remapeado.",
    });
  }

  // Load rows from staged CSV (on first mapping) or existing minimized `import_row.raw`
  const stagePath = tempImportFilePath(batchRow.id, deps?.uploadsDir);
  let sourceRows: Array<{ rowNo: number; record: Record<string, string> }>;

  try {
    const buf = await readFile(stagePath);
    const parsed = parseCsvBuffer(buf);
    sourceRows = parsed.rows;
  } catch {
    const existingRows = await db
      .select({ rowNo: importRow.rowNo, raw: importRow.raw })
      .from(importRow)
      .where(eq(importRow.batchId, batchRow.id));

    if (existingRows.length === 0) {
      return err({
        code: "NOT_FOUND",
        message:
          "Arquivo temporário do lote não encontrado. Envie o CSV novamente.",
      });
    }
    sourceRows = existingRows.map((r) => ({ rowNo: r.rowNo, record: r.raw }));
  }

  // Determine ONLY the mapped CSV column names for LGPD minimization (AC-18)
  const cols = mapping.columns;
  const mappedColumnNames = new Set<string>(
    [
      cols.name,
      cols.price,
      cols.category,
      cols.ean,
      cols.sku,
      cols.trierCode,
      cols.brand,
      cols.description,
      cols.activeIngredient,
      cols.msRegistration,
      cols.department,
      cols.tarja,
      ...(mapping.options.importStock
        ? Object.values(cols.stockByUnit)
        : []),
    ].filter((c): c is string => Boolean(c)),
  );

  // Detect price column format once across all non-empty values (AC-11)
  const priceFormat = detectPriceColumnFormat(
    sourceRows.map((r) => r.record[cols.price]),
  );

  // Load existing categories & products into memory for O(1) validation
  const [allCategories, allProducts] = await Promise.all([
    db.select().from(category),
    db
      .select({
        id: product.id,
        name: product.name,
        description: product.description,
        ean: product.ean,
        sku: product.sku,
        trierCode: product.trierCode,
        priceCents: product.priceCents,
        status: product.status,
        reviewedBy: product.reviewedBy,
        updatedAt: product.updatedAt,
      })
      .from(product),
  ]);

  const categoryById = new Map(allCategories.map((c) => [c.id, c]));
  const productByTrier = new Map<number, (typeof allProducts)[number]>();
  const productByEan = new Map<string, (typeof allProducts)[number]>();
  const productBySku = new Map<string, (typeof allProducts)[number]>();

  for (const p of allProducts) {
    if (p.trierCode !== null) productByTrier.set(p.trierCode, p);
    if (p.ean !== null) productByEan.set(p.ean, p);
    if (p.sku !== null) productBySku.set(p.sku, p);
  }

  // Track in-file duplicates (AC-4)
  const seenTrier = new Set<number>();
  const seenEan = new Set<string>();
  const seenSku = new Set<string>();

  const rowsToInsert: Array<typeof importRow.$inferInsert> = [];
  const stats: ImportBatchStats = {
    totalRows: sourceRows.length,
    newCount: 0,
    updateCount: 0,
    unchangedCount: 0,
    errorCount: 0,
    quarantineCount: 0,
    skippedCount: 0,
    bigPriceWarningCount: 0,
  };

  for (const src of sourceRows) {
    // Minimized raw record: ONLY mapped columns (AC-18)
    const minimizedRaw: Record<string, string> = {};
    for (const colName of mappedColumnNames) {
      if (colName in src.record) {
        minimizedRaw[colName] = src.record[colName] ?? "";
      }
    }

    const errors: Array<{ field: string; message: string }> = [];

    const externalCat = (src.record[cols.category] ?? "").trim();
    const mappedCatId = mapping.categoryMap[externalCat];
    if (mappedCatId === IGNORE_CATEGORY_SENTINEL) {
      stats.skippedCount += 1;
      rowsToInsert.push({
        batchId: batchRow.id,
        rowNo: src.rowNo,
        raw: minimizedRaw,
        normalized: null,
        status: "skipped",
        errors: [],
      });
      continue;
    }

    const targetCategory = mappedCatId ? categoryById.get(mappedCatId) : undefined;
    if (!targetCategory) {
      errors.push({
        field: "category",
        message: `Categoria externa "${externalCat || "(vazia)"}" sem mapeamento válido.`,
      });
    }

    const name = (src.record[cols.name] ?? "").trim();
    if (name.length < 3 || name.length > 200) {
      errors.push({
        field: "name",
        message: "Nome deve ter entre 3 e 200 caracteres.",
      });
    }

    const description = cols.description
      ? (src.record[cols.description] ?? "").trim()
      : "";
    if (description.length > 4000) {
      errors.push({
        field: "description",
        message: "Descrição excede o limite de 4.000 caracteres.",
      });
    }

    // Price via pure string arithmetic (AC-11)
    const rawPrice = src.record[cols.price] ?? "";
    const parsedPrice = parsePriceTextToCents(rawPrice, priceFormat);
    if (!parsedPrice.ok) {
      errors.push({ field: "price", message: parsedPrice.message });
    }

    // Optional identifiers: trier_code, ean, sku
    let trierCode: number | null = null;
    if (cols.trierCode) {
      const rawTrier = (src.record[cols.trierCode] ?? "").trim();
      if (rawTrier.length > 0) {
        if (!/^\d+$/.test(rawTrier) || Number(rawTrier) <= 0 || !Number.isSafeInteger(Number(rawTrier))) {
          errors.push({
            field: "trier_code",
            message: `Código Trier inválido ("${rawTrier}").`,
          });
        } else {
          trierCode = Number(rawTrier);
          if (seenTrier.has(trierCode)) {
            errors.push({
              field: "trier_code",
              message: `Código Trier ${trierCode} duplicado no arquivo.`,
            });
          } else {
            seenTrier.add(trierCode);
          }
        }
      }
    }

    let ean: string | null = null;
    if (cols.ean) {
      const rawEan = (src.record[cols.ean] ?? "").trim();
      if (rawEan.length > 0) {
        const norm = normalizeGtin(rawEan);
        if (!isValidGtin(norm)) {
          errors.push({
            field: "ean",
            message: `EAN/GTIN inválido ("${rawEan}").`,
          });
        } else if (seenEan.has(norm)) {
          errors.push({
            field: "ean",
            message: `EAN ${norm} duplicado no arquivo.`,
          });
        } else {
          ean = norm;
          seenEan.add(norm);
        }
      }
    }

    let sku: string | null = null;
    if (cols.sku) {
      const rawSku = (src.record[cols.sku] ?? "").trim();
      if (rawSku.length > 0) {
        if (rawSku.length > 64) {
          errors.push({
            field: "sku",
            message: "SKU excede o limite de 64 caracteres.",
          });
        } else if (seenSku.has(rawSku)) {
          errors.push({
            field: "sku",
            message: `SKU "${rawSku}" duplicado no arquivo.`,
          });
        } else {
          sku = rawSku;
          seenSku.add(rawSku);
        }
      }
    }

    // Optional stock columns (only when importStock is enabled)
    const stockByUnit: Record<string, number> = {};
    if (mapping.options.importStock) {
      for (const [unitId, colName] of Object.entries(cols.stockByUnit)) {
        const rawQty = (src.record[colName] ?? "").trim();
        if (rawQty.length === 0) continue;
        if (!/^\d+$/.test(rawQty)) {
          errors.push({
            field: `stock:${colName}`,
            message: `Quantidade de estoque inválida ("${rawQty}").`,
          });
        } else {
          const qty = Number(rawQty);
          if (qty < 0 || qty > MAX_STOCK_ON_HAND) {
            errors.push({
              field: `stock:${colName}`,
              message: `Quantidade de estoque fora da faixa (0..${MAX_STOCK_ON_HAND}).`,
            });
          } else {
            stockByUnit[unitId] = qty;
          }
        }
      }
    }

    // Upsert key resolution: trier_code > ean > sku; ambiguity (matches 2 distinct products) = error (AC-4)
    const matchedProducts = new Map<string, (typeof allProducts)[number]>();
    const byTrier = trierCode !== null ? productByTrier.get(trierCode) : undefined;
    const byEan = ean !== null ? productByEan.get(ean) : undefined;
    const bySku = sku !== null ? productBySku.get(sku) : undefined;

    if (byTrier) matchedProducts.set(byTrier.id, byTrier);
    if (byEan) matchedProducts.set(byEan.id, byEan);
    if (bySku) matchedProducts.set(bySku.id, bySku);

    if (matchedProducts.size > 1) {
      errors.push({
        field: "upsert_key",
        message:
          "Ambiguidade: trier_code/EAN/SKU correspondem a produtos diferentes já cadastrados.",
      });
    }

    if (errors.length > 0 || !parsedPrice.ok || !targetCategory) {
      stats.errorCount += 1;
      rowsToInsert.push({
        batchId: batchRow.id,
        rowNo: src.rowNo,
        raw: minimizedRaw,
        normalized: null,
        status: "error",
        errors,
      });
      continue;
    }

    const existing = byTrier ?? byEan ?? bySku ?? null;

    // AC-20: Rejected/archived products are NEVER resurrected or recreated on future imports
    if (existing && existing.status === "archived") {
      stats.skippedCount += 1;
      rowsToInsert.push({
        batchId: batchRow.id,
        rowNo: src.rowNo,
        raw: minimizedRaw,
        normalized: null,
        status: "skipped",
        errors: [
          {
            field: "status",
            message: "Produto rejeitado/arquivado; linha ignorada.",
          },
        ],
      });
      continue;
    }

    const priceCents = parsedPrice.cents;
    const brandName = cols.brand
      ? (src.record[cols.brand] ?? "").trim() || null
      : null;

    // Risk & quarantine evaluation (ADR-006, AC-2, AC-16, AC-17)
    const riskReasons: string[] = [];
    const riskFields: Array<[string, string | null | undefined]> = [
      ["active_ingredient", cols.activeIngredient],
      ["ms_registration", cols.msRegistration],
      ["department", cols.department],
      ["tarja", cols.tarja],
    ];
    for (const [label, colName] of riskFields) {
      if (colName && (src.record[colName] ?? "").trim().length > 0) {
        riskReasons.push(`risk_field:${label}`);
      }
    }
    if (!targetCategory.sellable) {
      riskReasons.push("category_not_sellable");
    }

    const effectiveName =
      existing && !mapping.options.updateNameDescription ? existing.name : name;
    const effectiveDesc =
      existing && !mapping.options.updateNameDescription
        ? existing.description
        : description;

    const signals = scanText(`${effectiveName} ${effectiveDesc}`);
    if (signals.length > 0) {
      riskReasons.push(
        `medicine_signals:${Array.from(new Set(signals.map((s) => s.code))).join(",")}`,
      );
    }

    // Pharmacist-approved products do NOT return to quarantine unless name/description actually changed
    // with updateNameDescription enabled, OR a risk field / non-sellable category is triggered
    const nameOrDescChanged =
      existing !== null &&
      mapping.options.updateNameDescription &&
      (existing.name !== name || existing.description !== description);

    const exemptFromReQuarantine =
      existing !== null &&
      existing.reviewedBy !== null &&
      !nameOrDescChanged &&
      !riskReasons.some(
        (r) => r.startsWith("risk_field:") || r === "category_not_sellable",
      );

    const isQuarantined = riskReasons.length > 0 && !exemptFromReQuarantine;

    let bigPriceWarning = false;
    if (existing && existing.priceCents > 0 && priceCents !== existing.priceCents) {
      const pct =
        (Math.abs(priceCents - existing.priceCents) / existing.priceCents) * 100;
      if (pct > 50) {
        bigPriceWarning = true;
        stats.bigPriceWarningCount += 1;
      }
    }

    let action: "create" | "update" | "unchanged" = "create";
    if (existing) {
      const priceChanged = existing.priceCents !== priceCents;
      const textChanged = nameOrDescChanged;
      const stockHasUpdates = Object.keys(stockByUnit).length > 0;
      action =
        priceChanged || textChanged || isQuarantined || stockHasUpdates
          ? "update"
          : "unchanged";
    }

    if (isQuarantined) {
      stats.quarantineCount += 1;
    } else if (action === "create") {
      stats.newCount += 1;
    } else if (action === "update") {
      stats.updateCount += 1;
    } else {
      stats.unchangedCount += 1;
    }

    const normalized: NormalizedImportRow = {
      action,
      targetProductId: existing?.id ?? null,
      targetUpdatedAt: existing ? existing.updatedAt.toISOString() : null,
      name,
      description,
      categoryId: targetCategory.id,
      brandName,
      ean,
      sku,
      trierCode,
      priceCents,
      bigPriceWarning,
      quarantineReason: isQuarantined ? riskReasons.join("; ") : null,
      stockByUnit,
    };

    rowsToInsert.push({
      batchId: batchRow.id,
      rowNo: src.rowNo,
      raw: minimizedRaw,
      normalized: normalized as unknown as Record<string, unknown>,
      status: isQuarantined ? "quarantine" : "ok",
      errors: [],
    });
  }

  // Persist minimized rows and validated status in a transaction
  const updatedBatch = await db.transaction(async (tx) => {
    await tx.delete(importRow).where(eq(importRow.batchId, batchRow.id));

    for (let i = 0; i < rowsToInsert.length; i += 500) {
      await tx.insert(importRow).values(rowsToInsert.slice(i, i + 500));
    }

    const [updated] = await tx
      .update(importBatch)
      .set({
        status: "validated",
        mapping: mapping as unknown as Record<string, unknown>,
        stats: stats as unknown as Record<string, unknown>,
      })
      .where(eq(importBatch.id, batchRow.id))
      .returning();

    if (!updated) {
      throw new Error("Failed to update import_batch status to validated");
    }
    return updated;
  });

  // Remove staged CSV file now that minimized rows are persisted
  await unlink(stagePath).catch(() => undefined);

  // Persist reusable column mapping in `catalog.importMapping` setting
  const flatMapping: Record<string, string> = {};
  for (const [k, v] of Object.entries(mapping.columns)) {
    if (typeof v === "string" && v.length > 0) {
      flatMapping[k] = v;
    }
  }
  await setSetting(actor, "catalog.importMapping", flatMapping, { db }).catch(
    () => undefined,
  );

  return ok({
    batch: mapBatchRow(updatedBatch),
    stats,
  });
}

/**
 * Step 4 of CSV import wizard: atomically applies a validated batch in a SINGLE transaction (AC-12).
 * - Advisory lock ensures only one batch applies at a time.
 * - `UPDATE import_batch SET status = 'applied' WHERE id = $1 AND status = 'validated' RETURNING *`
 *   prevents double application even under concurrent requests (AC-3, AC-13).
 * - Products modified manually between preview and apply are skipped as `stale` (AC-14).
 * - Stock is ONLY written when `mapping.options.importStock` is true, via `applyStockBatch` (AC-5, AC-15).
 */
export async function applyImportBatch(
  actor: Actor,
  rawInput: {
    batchId: string;
    confirmBigPriceChanges?: boolean;
    /** Internal test hook for AC-12 atomicity rollback testing. */
    injectFailureAtRow?: number;
  },
  deps?: ImportCommandDeps,
): Promise<Result<{ batch: ImportBatchDto; stats: ImportBatchStats }, CatalogError>> {
  const authz = authorize(actor, "catalog.import_csv");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const actorMeta = getActorMeta(actor);

  const txResult = await db.transaction(async (tx) => {
    // Serialize batch application across concurrent workers/requests
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${IMPORT_APPLY_ADVISORY_LOCK_KEY})`,
    );

    const [claimed] = await tx
      .update(importBatch)
      .set({ status: "applied", appliedAt: now })
      .where(
        and(
          eq(importBatch.id, rawInput.batchId),
          eq(importBatch.status, "validated"),
        ),
      )
      .returning();

    if (!claimed) {
      const [existing] = await tx
        .select({ status: importBatch.status })
        .from(importBatch)
        .where(eq(importBatch.id, rawInput.batchId))
        .limit(1);

      if (!existing) {
        return err<CatalogError>({
          code: "NOT_FOUND",
          message: "Lote de importação não encontrado.",
        });
      }
      if (existing.status === "applied") {
        return err<CatalogError>({
          code: "CONFLICT",
          message: "Lote já aplicado.",
        });
      }
      return err<CatalogError>({
        code: "CONFLICT",
        message: `Lote precisa estar validado antes de aplicar (status atual: ${existing.status}).`,
      });
    }

    const mapping = claimed.mapping as unknown as ImportMappingPayload;
    const confirmBig =
      rawInput.confirmBigPriceChanges ??
      mapping?.options?.confirmBigPriceChanges ??
      false;

    // Re-verify per-unit stock.edit authorization before applying stock (AC-15)
    if (mapping?.options?.importStock) {
      for (const unitId of Object.keys(mapping.columns?.stockByUnit ?? {})) {
        const unitAuthz = authorize(actor, "stock.edit", { unitId });
        if (isErr(unitAuthz)) {
          return err<CatalogError>({
            code: "FORBIDDEN",
            message:
              "Você não tem permissão para importar estoque para uma das unidades mapeadas.",
          });
        }
      }
    }

    const rows = await tx
      .select()
      .from(importRow)
      .where(
        and(
          eq(importRow.batchId, claimed.id),
          inArray(importRow.status, ["ok", "quarantine"]),
        ),
      );

    // Load current products for stale detection & existing slugs
    const [existingProducts, existingBrands] = await Promise.all([
      tx
        .select({
          id: product.id,
          slug: product.slug,
          status: product.status,
          updatedAt: product.updatedAt,
        })
        .from(product),
      tx.select({ id: brand.id, slug: brand.slug, name: brand.name }).from(brand),
    ]);

    const productById = new Map(existingProducts.map((p) => [p.id, p]));
    const usedSlugs = new Set(existingProducts.map((p) => p.slug));
    const brandIdBySlug = new Map(existingBrands.map((b) => [b.slug, b.id]));

    const allocateUniqueSlug = (name: string): string => {
      const base = slugify(name);
      if (!usedSlugs.has(base)) {
        usedSlugs.add(base);
        return base;
      }
      let suffix = 2;
      while (usedSlugs.has(`${base}-${suffix}`)) {
        suffix += 1;
      }
      const chosen = `${base}-${suffix}`;
      usedSlugs.add(chosen);
      return chosen;
    };

    // Ensure all referenced brands exist
    const neededBrands = new Map<string, string>();
    for (const r of rows) {
      const norm = r.normalized as unknown as NormalizedImportRow | null;
      if (norm?.brandName) {
        const bSlug = slugify(norm.brandName);
        if (!brandIdBySlug.has(bSlug) && !neededBrands.has(bSlug)) {
          neededBrands.set(bSlug, norm.brandName);
        }
      }
    }
    if (neededBrands.size > 0) {
      const insertedBrands = await tx
        .insert(brand)
        .values(
          Array.from(neededBrands.entries()).map(([slug, name]) => ({
            slug,
            name,
          })),
        )
        .onConflictDoNothing({ target: brand.slug })
        .returning({ id: brand.id, slug: brand.slug });
      for (const b of insertedBrands) {
        brandIdBySlug.set(b.slug, b.id);
      }
    }

    let appliedCount = 0;
    let staleCount = 0;
    let quarantineAppliedCount = 0;
    const stockInputs: ApplyStockInput[] = [];
    const newProductRows: Array<{
      rowNo: number;
      values: typeof product.$inferInsert;
      stockByUnit: Record<string, number>;
    }> = [];

    for (const r of rows) {
      if (
        rawInput.injectFailureAtRow !== undefined &&
        r.rowNo === rawInput.injectFailureAtRow
      ) {
        throw new Error(`Injected failure at row ${r.rowNo}`);
      }

      const norm = r.normalized as unknown as NormalizedImportRow | null;
      if (!norm) continue;

      // AC-6: >50% price change without explicit confirmation is skipped
      if (norm.bigPriceWarning && !confirmBig) {
        continue;
      }

      const brandId = norm.brandName
        ? (brandIdBySlug.get(slugify(norm.brandName)) ?? null)
        : null;

      if (norm.targetProductId) {
        const current = productById.get(norm.targetProductId);
        if (!current) continue;

        // AC-14: Skip if product was edited manually between validation and apply
        if (
          norm.targetUpdatedAt &&
          current.updatedAt.toISOString() !== norm.targetUpdatedAt
        ) {
          staleCount += 1;
          await tx
            .update(importRow)
            .set({
              status: "skipped",
              errors: [
                {
                  field: "stale",
                  message:
                    "Produto editado manualmente após a prévia; linha ignorada.",
                },
              ],
            })
            .where(
              and(
                eq(importRow.batchId, claimed.id),
                eq(importRow.rowNo, r.rowNo),
              ),
            );
          continue;
        }

        const isQuarantine = r.status === "quarantine";
        const updateSet: Partial<typeof product.$inferInsert> = {
          priceCents: norm.priceCents,
          updatedAt: now,
        };

        if (mapping.options.updateNameDescription) {
          updateSet.name = norm.name;
          updateSet.description = norm.description;
          updateSet.categoryId = norm.categoryId;
          if (brandId !== null) updateSet.brandId = brandId;
        }

        // AC-16: Published product that now triggers signals moves to `quarantined` with audit
        if (isQuarantine) {
          updateSet.status = "quarantined";
          updateSet.quarantineReason = norm.quarantineReason;
          quarantineAppliedCount += 1;
        }

        await tx
          .update(product)
          .set(updateSet)
          .where(eq(product.id, current.id));

        if (isQuarantine && current.status === "published") {
          await recordAudit(tx, {
            actor: actorMeta,
            action: "product.quarantined_on_import",
            entityType: "product",
            entityId: current.id,
            payload: {
              batchId: claimed.id,
              statusBefore: current.status,
              statusAfter: "quarantined",
            },
          });
        }

        if (mapping.options.importStock) {
          for (const [unitId, qty] of Object.entries(norm.stockByUnit)) {
            stockInputs.push({
              unitId,
              productId: current.id,
              newOnHand: qty,
              reason: "IMPORT",
              referenceType: "import_batch",
              referenceId: claimed.id,
              actorId: actorMeta.id,
              now,
            });
          }
        }

        appliedCount += 1;
      } else {
        // AC-17: New product is ALWAYS `draft` or `quarantined`, NEVER `published`
        const isQuarantine = r.status === "quarantine";
        if (isQuarantine) quarantineAppliedCount += 1;

        newProductRows.push({
          rowNo: r.rowNo,
          values: {
            slug: allocateUniqueSlug(norm.name),
            name: norm.name,
            description: norm.description,
            categoryId: norm.categoryId,
            brandId,
            ean: norm.ean,
            sku: norm.sku,
            trierCode: norm.trierCode,
            priceCents: norm.priceCents,
            status: isQuarantine ? "quarantined" : "draft",
            quarantineReason: isQuarantine ? norm.quarantineReason : null,
            publishedOnce: false,
            createdBy: actorMeta.id,
            createdAt: now,
            updatedAt: now,
          },
          stockByUnit: norm.stockByUnit,
        });
      }
    }

    // Batch insert new products in chunks of 500
    for (let i = 0; i < newProductRows.length; i += 500) {
      const chunk = newProductRows.slice(i, i + 500);
      const inserted = await tx
        .insert(product)
        .values(chunk.map((c) => c.values))
        .returning({ id: product.id });

      appliedCount += inserted.length;

      if (mapping.options.importStock) {
        for (let j = 0; j < inserted.length; j++) {
          const prodId = inserted[j]!.id;
          const stockMap = chunk[j]!.stockByUnit;
          for (const [unitId, qty] of Object.entries(stockMap)) {
            stockInputs.push({
              unitId,
              productId: prodId,
              newOnHand: qty,
              reason: "IMPORT",
              referenceType: "import_batch",
              referenceId: claimed.id,
              actorId: actorMeta.id,
              now,
            });
          }
        }
      }
    }

    let stockUpdatedCount = 0;
    let stockWarningCount = 0;
    if (mapping.options.importStock && stockInputs.length > 0) {
      const batchStockRes = await applyStockBatch(tx, stockInputs);
      if (isErr(batchStockRes)) {
        return err<CatalogError>({
          code: "VALIDATION_ERROR",
          message: batchStockRes.error.message,
        });
      }
      stockUpdatedCount = batchStockRes.value.length;
      stockWarningCount = batchStockRes.value.filter(
        (r) => r.warnings.length > 0,
      ).length;
    }

    const baseStats = (claimed.stats ?? {}) as Partial<ImportBatchStats>;
    const finalStats: ImportBatchStats = {
      totalRows: baseStats.totalRows ?? rows.length,
      newCount: baseStats.newCount ?? 0,
      updateCount: baseStats.updateCount ?? 0,
      unchangedCount: baseStats.unchangedCount ?? 0,
      errorCount: baseStats.errorCount ?? 0,
      quarantineCount: quarantineAppliedCount,
      skippedCount: (baseStats.skippedCount ?? 0) + staleCount,
      bigPriceWarningCount: baseStats.bigPriceWarningCount ?? 0,
      staleCount,
      appliedCount,
      stockUpdatedCount,
      stockWarningCount,
    };

    const [finalBatch] = await tx
      .update(importBatch)
      .set({ stats: finalStats as unknown as Record<string, unknown> })
      .where(eq(importBatch.id, claimed.id))
      .returning();

    await recordAudit(tx, {
      actor: actorMeta,
      action: "catalog.import_apply",
      entityType: "import_batch",
      entityId: claimed.id,
      payload: {
        fileHash: claimed.fileHash,
        appliedCount,
        quarantineCount: quarantineAppliedCount,
        staleCount,
        errorCount: finalStats.errorCount,
        stockUpdatedCount,
        stockWarningCount,
      },
    });

    return ok({
      batch: mapBatchRow(finalBatch ?? claimed),
      stats: finalStats,
    });
  });

  if (isErr(txResult)) {
    return txResult;
  }

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  return txResult;
}

/**
 * Approves a quarantined product -> `draft` (pharmacist/admin only, AC-7).
 */
export async function approveQuarantinedProduct(
  actor: Actor,
  rawInput: { productId: string; note?: string },
  deps?: ImportCommandDeps,
): Promise<Result<ProductDto, CatalogError>> {
  const authz = authorize(actor, "product.approve_quarantine");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = quarantineDecisionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const actorMeta = getActorMeta(actor);

  const [existing] = await db
    .select({ id: product.id, status: product.status })
    .from(product)
    .where(eq(product.id, parsed.data.productId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }
  if (existing.status !== "quarantined") {
    return err({
      code: "CONFLICT",
      message: "Apenas produtos em quarentena podem ser aprovados.",
    });
  }

  await db.transaction(async (tx) => {
    await tx
      .update(product)
      .set({
        status: "draft",
        quarantineReason: null,
        reviewedBy: actorMeta.id,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(product.id, existing.id));

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.quarantine_approved",
      entityType: "product",
      entityId: existing.id,
      payload: {
        statusBefore: "quarantined",
        statusAfter: "draft",
        hasNote: parsed.data.note.length > 0,
      },
    });
  });

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  const loaded = await getProductById(actor, existing.id, { db });
  if (isErr(loaded) || !loaded.value) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível recarregar o produto aprovado.",
    });
  }
  return ok(loaded.value);
}

/**
 * Rejects a quarantined product -> `archived` (pharmacist/admin only, AC-7).
 */
export async function rejectQuarantinedProduct(
  actor: Actor,
  rawInput: { productId: string; note?: string },
  deps?: ImportCommandDeps,
): Promise<Result<ProductDto, CatalogError>> {
  const authz = authorize(actor, "product.approve_quarantine");
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const parsed = quarantineDecisionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    });
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const actorMeta = getActorMeta(actor);

  const [existing] = await db
    .select({ id: product.id, status: product.status })
    .from(product)
    .where(eq(product.id, parsed.data.productId))
    .limit(1);

  if (!existing) {
    return err({ code: "NOT_FOUND", message: "Produto não encontrado." });
  }
  if (existing.status !== "quarantined") {
    return err({
      code: "CONFLICT",
      message: "Apenas produtos em quarentena podem ser rejeitados.",
    });
  }

  await db.transaction(async (tx) => {
    await tx
      .update(product)
      .set({
        status: "archived",
        reviewedBy: actorMeta.id,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(product.id, existing.id));

    await recordAudit(tx, {
      actor: actorMeta,
      action: "product.quarantine_rejected",
      entityType: "product",
      entityId: existing.id,
      payload: {
        statusBefore: "quarantined",
        statusAfter: "archived",
        hasNote: parsed.data.note.length > 0,
      },
    });
  });

  invalidateTags(["catalog"]);
  deps?.onCacheInvalidate?.();
  const loaded = await getProductById(actor, existing.id, { db });
  if (isErr(loaded) || !loaded.value) {
    return err({
      code: "INTERNAL_ERROR",
      message: "Não foi possível recarregar o produto arquivado.",
    });
  }
  return ok(loaded.value);
}
