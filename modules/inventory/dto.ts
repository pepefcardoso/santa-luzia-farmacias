import { z } from "zod";
import type { AvailabilityStatus } from "./availability";
import type { StockMovementReason, StockReservationStatus } from "./schema";

export type { AvailabilityStatus, StockMovementReason, StockReservationStatus };

export { sanitizeCsvCell } from "./csv";

export const MAX_STOCK_ON_HAND = 100_000;

export interface StockWarning {
  code: "reserved_exceeds_on_hand";
  reservedQty: number;
}

export interface CommitShortfallItem {
  productId: string;
  missing: number;
}

export interface InsufficientStockItem {
  productId: string;
  requested: number;
  available: number;
}

export interface InventoryError {
  code:
    | "FORBIDDEN"
    | "UNAUTHENTICATED"
    | "VALIDATION_ERROR"
    | "NOT_FOUND"
    | "NEGATIVE_STOCK"
    | "VERSION_CONFLICT"
    | "INSUFFICIENT_STOCK"
    | "RESERVATION_NOT_FOUND"
    | "RESERVATION_EXPIRED"
    | "INVALID_ADJUSTMENT";
  message: string;
  currentOnHand?: number;
  currentVersion?: number;
  insufficient?: InsufficientStockItem[];
}

export interface StockLevelDto {
  unitId: string;
  unitName: string;
  unitShortName: string;
  productId: string;
  onHand: number;
  reserved: number;
  available: number;
  version: number;
  countedAt: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface StockMovementDto {
  id: string;
  unitId: string;
  productId: string;
  delta: number;
  before: number;
  after: number;
  reason: StockMovementReason;
  referenceType: string | null;
  referenceId: string | null;
  actorId: string | null;
  note: string | null;
  createdAt: string;
}

export interface StockReservationDto {
  id: string;
  unitId: string;
  productId: string;
  qty: number;
  referenceType: string;
  referenceId: string;
  status: StockReservationStatus;
  expiresAt: string;
  createdAt: string;
  closedAt: string | null;
}

export const setUnitProductStockInputSchema = z
  .object({
    unitId: z.uuid("Unidade inválida."),
    productId: z.uuid("Produto inválido."),
    newOnHand: z
      .number({ message: "Informe a quantidade em estoque." })
      .int("A quantidade deve ser um número inteiro.")
      .min(0, "O estoque não pode ser negativo.")
      .max(MAX_STOCK_ON_HAND, `Quantidade máxima permitida é ${MAX_STOCK_ON_HAND}.`),
    expectedVersion: z.number().int().min(0).optional(),
    reason: z
      .enum(["MANUAL_EDIT", "REVIEW_PAGE", "IMPORT"])
      .optional()
      .default("MANUAL_EDIT"),
    note: z
      .string()
      .trim()
      .max(200, "Observação deve ter no máximo 200 caracteres.")
      .nullable()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : null)),
  })
  .strict();

export type SetUnitProductStockInput = z.input<
  typeof setUnitProductStockInputSchema
>;

export const MAX_REVIEW_BATCH_SIZE = 200;

export type StockReviewPresetFilter =
  | "all"
  | "out_of_stock"
  | "low_stock"
  | "stale";

export interface StockReviewCursor {
  name: string;
  id: string;
}

export interface StockReviewFilter {
  unitId: string;
  query?: string;
  categoryId?: string;
  preset?: StockReviewPresetFilter;
  cursor?: StockReviewCursor | null;
  limit?: number;
}

export interface StockReviewRowDto {
  productId: string;
  name: string;
  ean: string | null;
  sku: string | null;
  categoryId: string;
  categoryName: string;
  primaryImageStorageKey: string | null;
  primaryImageAlt: string | null;
  primaryImageWidth: number | null;
  primaryImageHeight: number | null;
  onHand: number;
  reserved: number;
  available: number;
  version: number;
  countedAt: string | null;
  countedBy: string | null;
  countedByName: string | null;
  isStale: boolean;
}

export interface StockReviewPageDto {
  unitId: string;
  items: StockReviewRowDto[];
  nextCursor: StockReviewCursor | null;
  lowThreshold: number;
  reviewStaleDays: number;
  bigChangeConfirmPct: number;
}

export interface RawStockReviewChange {
  productId: string;
  newOnHand: unknown;
  loadedVersion: unknown;
}

export interface SaveStockReviewInput {
  unitId: string;
  changes: readonly RawStockReviewChange[];
  reviewed?: readonly string[];
  confirmedBig?: readonly string[];
}

export type SaveStockReviewLineResult =
  | {
      productId: string;
      status: "ok";
      before: number;
      after: number;
      version: number;
      warnings: StockWarning[];
    }
  | {
      productId: string;
      status: "conflict";
      currentOnHand: number;
      currentVersion: number;
      message: string;
    }
  | {
      productId: string;
      status: "error";
      code:
        | "VALIDATION_ERROR"
        | "BIG_CHANGE_CONFIRMATION_REQUIRED"
        | "NEGATIVE_STOCK"
        | "NOT_FOUND";
      message: string;
    };

export interface SaveStockReviewResult {
  unitId: string;
  results: SaveStockReviewLineResult[];
  countedProductIds: string[];
  okCount: number;
  conflictCount: number;
  errorCount: number;
}

/**
 * Checks whether a stock reduction exceeds `bigChangeConfirmPct` or zeroes out
 * a product with relevant stock (>= 5 units) (F2-05 AC-3).
 */
export function isBigStockDrop(input: {
  before: number;
  after: number;
  bigChangeConfirmPct: number;
}): boolean {
  if (input.after >= input.before || input.before <= 0) {
    return false;
  }
  const dropPct = ((input.before - input.after) / input.before) * 100;
  if (dropPct >= input.bigChangeConfirmPct) {
    return true;
  }
  return input.after === 0 && input.before >= 5;
}
