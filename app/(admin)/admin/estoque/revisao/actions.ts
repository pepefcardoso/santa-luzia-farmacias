"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import { withStaffAction } from "@/modules/identity/commands";
import { saveStockReview } from "@/modules/inventory/commands";
import { MAX_REVIEW_BATCH_SIZE } from "@/modules/inventory/dto";
import { exportStockReviewCsv } from "@/modules/inventory/queries";

const saveStockReviewActionSchema = z
  .object({
    unitId: z.uuid("Unidade inválida."),
    changes: z
      .array(
        z.object({
          productId: z.string(),
          newOnHand: z.unknown(),
          loadedVersion: z.unknown(),
        }),
      )
      .max(MAX_REVIEW_BATCH_SIZE),
    reviewed: z.array(z.string()).max(MAX_REVIEW_BATCH_SIZE).optional().default([]),
    confirmedBig: z
      .array(z.string())
      .max(MAX_REVIEW_BATCH_SIZE)
      .optional()
      .default([]),
  })
  .strict();

export const saveStockReviewAction = withStaffAction(
  "stock.edit",
  saveStockReviewActionSchema,
  async ({ actor, input }) => {
    const res = await saveStockReview(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/estoque/revisao");
    }
    return res;
  },
  {
    entityType: "stock_level",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const exportStockReviewCsvSchema = z
  .object({
    unitId: z.uuid("Unidade inválida."),
    query: z.string().trim().max(200).optional(),
    categoryId: z.uuid().optional(),
    preset: z
      .enum(["all", "out_of_stock", "low_stock", "stale"])
      .optional()
      .default("all"),
  })
  .strict();

export const exportStockReviewCsvAction = withStaffAction(
  "stock.view",
  exportStockReviewCsvSchema,
  async ({ actor, input }) => {
    return exportStockReviewCsv(actor, input);
  },
  {
    entityType: "stock_level",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);
