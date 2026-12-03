"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import {
  applyImportBatch,
  mapAndValidateImportBatch,
  uploadImportCsv,
} from "@/modules/catalog/commands";
import { importMappingPayloadSchema } from "@/modules/catalog/dto";
import { exportImportBatchErrorsCsv } from "@/modules/catalog/queries";
import { withStaffAction } from "@/modules/identity/commands";

const MAX_CSV_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_CSV_MIME = new Set([
  "",
  "text/csv",
  "text/plain",
  "application/csv",
  "application/vnd.ms-excel",
  "application/octet-stream",
]);

const uploadCsvFormSchema = z
  .object({
    file: z
      .array(z.instanceof(File))
      .length(1, "Selecione exatamente 1 arquivo CSV.")
      .refine((arr) => arr[0]!.size > 0, {
        message: "O arquivo CSV está vazio.",
      })
      .refine((arr) => arr[0]!.size <= MAX_CSV_UPLOAD_BYTES, {
        message: "O arquivo CSV excede o limite máximo de 5 MB.",
      })
      .refine((arr) => ALLOWED_CSV_MIME.has(arr[0]!.type), {
        message: "Envie apenas arquivos CSV (.csv).",
      }),
  })
  .strict();

export const uploadImportCsvAction = withStaffAction(
  "catalog.import_csv",
  uploadCsvFormSchema,
  async ({ actor, input }) => {
    const file = input.file[0]!;
    const buffer = Buffer.from(await file.arrayBuffer());
    const res = await uploadImportCsv(actor, {
      filename: file.name,
      buffer,
    });
    if (isOk(res)) {
      revalidatePath("/admin/produtos/importar");
    }
    return res;
  },
  { entityType: "import_batch", audit: false, preserveFiles: true },
);

const mapValidateActionSchema = z
  .object({
    batchId: z.uuid("Lote inválido."),
    mapping: importMappingPayloadSchema,
  })
  .strict();

export const mapAndValidateImportBatchAction = withStaffAction(
  "catalog.import_csv",
  mapValidateActionSchema,
  async ({ actor, input }) => {
    const res = await mapAndValidateImportBatch(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/produtos/importar");
    }
    return res;
  },
  { entityType: "import_batch", audit: false },
);

const applyBatchActionSchema = z
  .object({
    batchId: z.uuid("Lote inválido."),
    confirmBigPriceChanges: z.boolean().optional().default(false),
  })
  .strict();

export const applyImportBatchAction = withStaffAction(
  "catalog.import_csv",
  applyBatchActionSchema,
  async ({ actor, input }) => {
    const res = await applyImportBatch(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/produtos/importar");
      revalidatePath("/admin/produtos");
      revalidatePath("/admin/produtos/quarentena");
    }
    return res;
  },
  { entityType: "import_batch", audit: false },
);

const exportErrorsSchema = z
  .object({
    batchId: z.uuid("Lote inválido."),
  })
  .strict();

export const exportImportBatchErrorsCsvAction = withStaffAction(
  "catalog.import_csv",
  exportErrorsSchema,
  async ({ actor, input }) => {
    return exportImportBatchErrorsCsv(actor, input.batchId);
  },
  { entityType: "import_batch", audit: false },
);
