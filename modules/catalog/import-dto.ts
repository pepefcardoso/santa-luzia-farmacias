import { z } from "zod";
import type { ImportBatchStatus, ImportRowStatus } from "./schema";

export type { ImportBatchStatus, ImportRowStatus };

export interface ImportColumnMapping {
  name: string;
  price: string;
  category: string;
  ean?: string | null;
  sku?: string | null;
  trierCode?: string | null;
  brand?: string | null;
  description?: string | null;
  activeIngredient?: string | null;
  msRegistration?: string | null;
  department?: string | null;
  tarja?: string | null;
  /** Optional unitId -> CSV column name for stock import (only when importStock is enabled). */
  stockByUnit?: Record<string, string>;
}

export interface ImportOptions {
  updateNameDescription: boolean;
  importStock: boolean;
  confirmBigPriceChanges: boolean;
}

export interface ImportMappingPayload {
  columns: ImportColumnMapping;
  /** External category name -> internal category UUID or "__IGNORE__". */
  categoryMap: Record<string, string>;
  options: ImportOptions;
}

export const importColumnMappingSchema = z
  .object({
    name: z.string().trim().min(1, "Mapeie a coluna de nome."),
    price: z.string().trim().min(1, "Mapeie a coluna de preço."),
    category: z.string().trim().min(1, "Mapeie a coluna de categoria."),
    ean: z.string().trim().nullable().optional().default(null),
    sku: z.string().trim().nullable().optional().default(null),
    trierCode: z.string().trim().nullable().optional().default(null),
    brand: z.string().trim().nullable().optional().default(null),
    description: z.string().trim().nullable().optional().default(null),
    activeIngredient: z.string().trim().nullable().optional().default(null),
    msRegistration: z.string().trim().nullable().optional().default(null),
    department: z.string().trim().nullable().optional().default(null),
    tarja: z.string().trim().nullable().optional().default(null),
    stockByUnit: z.record(z.uuid(), z.string().trim().min(1)).optional().default({}),
  })
  .strict();

export const importMappingPayloadSchema = z
  .object({
    columns: importColumnMappingSchema,
    categoryMap: z.record(z.string(), z.string()).default({}),
    options: z
      .object({
        updateNameDescription: z.boolean().default(false),
        importStock: z.boolean().default(false),
        confirmBigPriceChanges: z.boolean().default(false),
      })
      .strict()
      .default({
        updateNameDescription: false,
        importStock: false,
        confirmBigPriceChanges: false,
      }),
  })
  .strict();

export interface ImportBatchStats {
  totalRows: number;
  newCount: number;
  updateCount: number;
  unchangedCount: number;
  errorCount: number;
  quarantineCount: number;
  skippedCount: number;
  bigPriceWarningCount: number;
  staleCount?: number;
  appliedCount?: number;
  stockUpdatedCount?: number;
  stockWarningCount?: number;
}

export interface ImportBatchDto {
  id: string;
  fileHash: string;
  filename: string;
  encoding: string;
  delimiter: string;
  headers: string[];
  status: ImportBatchStatus;
  mapping: Partial<ImportMappingPayload>;
  stats: Partial<ImportBatchStats>;
  createdBy: string | null;
  createdAt: string;
  appliedAt: string | null;
}

export interface ImportRowDto {
  batchId: string;
  rowNo: number;
  raw: Record<string, string>;
  normalized: Record<string, unknown> | null;
  status: ImportRowStatus;
  errors: Array<{ field: string; message: string }>;
}

export const quarantineDecisionInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    note: z.string().trim().max(300).optional().default(""),
  })
  .strict();
