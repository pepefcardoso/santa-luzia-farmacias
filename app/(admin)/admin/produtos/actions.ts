"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import {
  archiveProduct,
  createProduct,
  deleteProductImage,
  publishProduct,
  reorderProductImages,
  setPrimaryProductImage,
  unarchiveProduct,
  unpublishProduct,
  updateProduct,
  updateProductImageAlt,
  updateProductPrice,
  uploadProductImages,
} from "@/modules/catalog/commands";
import { withStaffAction } from "@/modules/identity/commands";
import { setUnitProductStock } from "@/modules/inventory/commands";

const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : null));

const optionalInt = z
  .string()
  .trim()
  .optional()
  .transform((v) => {
    if (!v) return null;
    const num = Number(v);
    return Number.isFinite(num) ? num : Number.NaN;
  })
  .refine((v) => v === null || (Number.isInteger(v) && v > 0), {
    message: "Informe um número inteiro positivo.",
  });

const optionalCentsFromReais = z
  .string()
  .trim()
  .optional()
  .transform((v) => {
    if (!v) return null;
    const normalized = v.replace(/\./g, "").replace(",", ".");
    if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
      return Number.NaN;
    }
    const [whole, frac = ""] = normalized.split(".");
    const padded = (frac + "00").slice(0, 2);
    return Number(whole) * 100 + Number(padded);
  })
  .refine((v) => v === null || (Number.isInteger(v) && v >= 0), {
    message: "Valor monetário inválido. Use formato como 29,90.",
  });

const requiredCentsFromReais = z
  .string()
  .trim()
  .min(1, "Informe o preço.")
  .transform((v) => {
    const normalized = v.replace(/\./g, "").replace(",", ".");
    if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
      return Number.NaN;
    }
    const [whole, frac = ""] = normalized.split(".");
    const padded = (frac + "00").slice(0, 2);
    return Number(whole) * 100 + Number(padded);
  })
  .refine((v) => Number.isInteger(v) && v >= 0, {
    message: "Valor monetário inválido. Use formato como 29,90.",
  });

const optionalIsoDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? new Date(v) : null))
  .refine((v) => v === null || !Number.isNaN(v.getTime()), {
    message: "Data inválida.",
  });

const createProductFormSchema = z
  .object({
    name: z.string().trim().min(3, "Nome deve ter pelo menos 3 caracteres.").max(200),
    description: z.string().trim().max(5000).optional().default(""),
    categoryId: z.uuid("Selecione uma categoria válida."),
    brandId: optionalText,
    ean: optionalText,
    sku: optionalText,
    trierCode: optionalInt,
    maxPerCart: z.coerce.number().int().min(1).max(99).optional().default(10),
  })
  .strict();

export const createProductAction = withStaffAction(
  "product.edit",
  createProductFormSchema,
  async ({ actor, input }) => {
    const res = await createProduct(actor, {
      name: input.name,
      description: input.description,
      categoryId: input.categoryId,
      brandId: input.brandId,
      ean: input.ean,
      sku: input.sku,
      trierCode: input.trierCode,
      maxPerCart: input.maxPerCart,
    });
    if (isOk(res)) {
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "product", audit: false },
);

const updateProductFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    name: z.string().trim().min(3, "Nome deve ter pelo menos 3 caracteres.").max(200),
    description: z.string().trim().max(5000).optional().default(""),
    categoryId: z.uuid("Selecione uma categoria válida."),
    brandId: optionalText,
    ean: optionalText,
    sku: optionalText,
    trierCode: optionalInt,
    maxPerCart: z.coerce.number().int().min(1).max(99).optional().default(10),
  })
  .strict();

export const updateProductAction = withStaffAction(
  "product.edit",
  updateProductFormSchema,
  async ({ actor, input }) => {
    const res = await updateProduct(actor, {
      productId: input.productId,
      name: input.name,
      description: input.description,
      categoryId: input.categoryId,
      brandId: input.brandId,
      ean: input.ean,
      sku: input.sku,
      trierCode: input.trierCode,
      maxPerCart: input.maxPerCart,
    });
    if (isOk(res)) {
      revalidatePath("/admin/produtos");
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product", audit: false },
);

const updateProductPriceFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    priceBrl: requiredCentsFromReais,
    promoPriceBrl: optionalCentsFromReais,
    promoStartsAt: optionalIsoDate,
    promoEndsAt: optionalIsoDate,
  })
  .strict();

export const updateProductPriceAction = withStaffAction(
  "product.edit_price",
  updateProductPriceFormSchema,
  async ({ actor, input }) => {
    const res = await updateProductPrice(actor, {
      productId: input.productId,
      priceCents: input.priceBrl,
      promoPriceCents: input.promoPriceBrl,
      promoStartsAt: input.promoStartsAt,
      promoEndsAt: input.promoEndsAt,
    });
    if (isOk(res)) {
      revalidatePath("/admin/produtos");
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product", audit: false },
);

const productIdFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
  })
  .strict();

export const publishProductAction = withStaffAction(
  "product.publish",
  productIdFormSchema,
  async ({ actor, input }) => {
    const res = await publishProduct(actor, { productId: input.productId });
    if (isOk(res)) {
      revalidatePath("/admin/produtos");
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product", audit: false },
);

export const unpublishProductAction = withStaffAction(
  "product.publish",
  productIdFormSchema,
  async ({ actor, input }) => {
    const res = await unpublishProduct(actor, { productId: input.productId });
    if (isOk(res)) {
      revalidatePath("/admin/produtos");
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product", audit: false },
);

export const archiveProductAction = withStaffAction(
  "product.publish",
  productIdFormSchema,
  async ({ actor, input }) => {
    const res = await archiveProduct(actor, { productId: input.productId });
    if (isOk(res)) {
      revalidatePath("/admin/produtos");
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product", audit: false },
);

export const unarchiveProductAction = withStaffAction(
  "product.publish",
  productIdFormSchema,
  async ({ actor, input }) => {
    const res = await unarchiveProduct(actor, { productId: input.productId });
    if (isOk(res)) {
      revalidatePath("/admin/produtos");
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product", audit: false },
);

const ALLOWED_DECLARED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const MAX_UPLOAD_FILE_BYTES = 5 * 1024 * 1024;

const uploadProductImageFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    alt: z.string().trim().max(200).optional().default(""),
    // 1 file per Server Action request (UI uploads multiple files sequentially)
    file: z
      .array(z.instanceof(File))
      .length(1, "Envie exatamente 1 imagem por requisição.")
      .refine((arr) => arr[0]!.size > 0, {
        message: "O arquivo de imagem está vazio.",
      })
      .refine((arr) => arr[0]!.size <= MAX_UPLOAD_FILE_BYTES, {
        message: "A imagem excede o limite máximo de 5 MB.",
      })
      .refine(
        (arr) =>
          arr[0]!.type === "" || ALLOWED_DECLARED_IMAGE_TYPES.has(arr[0]!.type),
        {
          message: "Tipo de arquivo não suportado. Envie JPEG, PNG ou WebP.",
        },
      ),
  })
  .strict();

export const uploadProductImagesAction = withStaffAction(
  "product.edit",
  uploadProductImageFormSchema,
  async ({ actor, input }) => {
    const file = input.file[0]!;
    const arrayBuf = await file.arrayBuffer();

    const res = await uploadProductImages(actor, {
      productId: input.productId,
      files: [
        {
          buffer: Buffer.from(arrayBuf),
          alt: input.alt || undefined,
        },
      ],
    });
    if (isOk(res)) {
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product_image", audit: false, preserveFiles: true },
);

const productImageIdFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    imageId: z.uuid("Imagem inválida."),
  })
  .strict();

export const setPrimaryProductImageAction = withStaffAction(
  "product.edit",
  productImageIdFormSchema,
  async ({ actor, input }) => {
    const res = await setPrimaryProductImage(actor, input);
    if (isOk(res)) {
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product_image", audit: false },
);

export const deleteProductImageAction = withStaffAction(
  "product.edit",
  productImageIdFormSchema,
  async ({ actor, input }) => {
    const res = await deleteProductImage(actor, input);
    if (isOk(res)) {
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product_image", audit: false },
);

const updateProductImageAltFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    imageId: z.uuid("Imagem inválida."),
    alt: z.string().trim().min(1, "Informe o texto alternativo.").max(200),
  })
  .strict();

export const updateProductImageAltAction = withStaffAction(
  "product.edit",
  updateProductImageAltFormSchema,
  async ({ actor, input }) => {
    const res = await updateProductImageAlt(actor, input);
    if (isOk(res)) {
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product_image", audit: false },
);

const reorderProductImagesFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    imageIdsJson: z.string().min(2),
  })
  .strict();

export const reorderProductImagesAction = withStaffAction(
  "product.edit",
  reorderProductImagesFormSchema,
  async ({ actor, input }) => {
    let imageIds: unknown;
    try {
      imageIds = JSON.parse(input.imageIdsJson);
    } catch {
      return {
        ok: false as const,
        error: { code: "VALIDATION_ERROR", message: "Ordem de imagens inválida." },
      };
    }

    const res = await reorderProductImages(actor, {
      productId: input.productId,
      imageIds: Array.isArray(imageIds) ? (imageIds as string[]) : [],
    });
    if (isOk(res)) {
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  { entityType: "product_image", audit: false },
);

const setUnitProductStockFormSchema = z
  .object({
    unitId: z.uuid("Unidade inválida."),
    productId: z.uuid("Produto inválido."),
    newOnHand: z.coerce
      .number()
      .int("A quantidade deve ser um número inteiro.")
      .min(0, "O estoque não pode ser negativo.")
      .max(100_000, "Quantidade máxima permitida é 100000."),
    expectedVersion: z.coerce.number().int().min(0),
    note: z
      .string()
      .trim()
      .max(200, "Observação deve ter no máximo 200 caracteres.")
      .optional()
      .default(""),
  })
  .strict();

export const updateUnitProductStockAction = withStaffAction(
  "stock.edit",
  setUnitProductStockFormSchema,
  async ({ actor, input }) => {
    const res = await setUnitProductStock(actor, {
      unitId: input.unitId,
      productId: input.productId,
      newOnHand: input.newOnHand,
      expectedVersion: input.expectedVersion,
      reason: "MANUAL_EDIT",
      note: input.note || null,
    });
    if (isOk(res)) {
      revalidatePath(`/admin/produtos/${input.productId}`);
    }
    return res;
  },
  {
    entityType: "stock_level",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);
