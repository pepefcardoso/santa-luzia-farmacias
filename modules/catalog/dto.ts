import { z } from "zod";
import { isValidGtin, normalizeGtin } from "./rules";
import type { ProductStatus } from "./schema";

export type { ProductStatus };

export interface CatalogError {
  code:
    | "FORBIDDEN"
    | "UNAUTHENTICATED"
    | "VALIDATION_ERROR"
    | "NOT_FOUND"
    | "CONFLICT"
    | "PUBLISH_BLOCKED"
    | "INTERNAL_ERROR";
  message: string;
  reasons?: string[];
}

export interface CategoryDto {
  id: string;
  parentId: string | null;
  slug: string;
  name: string;
  sort: number;
  sellable: boolean;
  requiresReview: boolean;
  published: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BrandDto {
  id: string;
  slug: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductDto {
  id: string;
  slug: string;
  name: string;
  description: string;
  categoryId: string;
  categoryName: string;
  categorySellable: boolean;
  categoryRequiresReview: boolean;
  categoryPublished: boolean;
  brandId: string | null;
  brandName: string | null;
  ean: string | null;
  sku: string | null;
  trierCode: number | null;
  priceCents: number;
  promoPriceCents: number | null;
  promoStartsAt: string | null;
  promoEndsAt: string | null;
  maxPerCart: number;
  status: ProductStatus;
  quarantineReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  publishedOnce: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductListDto {
  items: ProductDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ProductImageDto {
  id: string;
  productId: string;
  storageKey: string;
  width: number;
  height: number;
  alt: string;
  sort: number;
  isPrimary: boolean;
  createdAt: string;
}

export function productImageSrc(
  storageKey: string,
  width: 320 | 640 | 1200 = 640,
): string {
  return `/media/${storageKey}-${width}.webp`;
}

export function productImageSrcSet(storageKey: string): string {
  return [
    `/media/${storageKey}-320.webp 320w`,
    `/media/${storageKey}-640.webp 640w`,
    `/media/${storageKey}-1200.webp 1200w`,
  ].join(", ");
}

export const setPrimaryProductImageInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    imageId: z.uuid("Imagem inválida."),
  })
  .strict();

export const reorderProductImagesInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    imageIds: z
      .array(z.uuid("Imagem inválida."))
      .min(1, "Informe a ordem das imagens."),
  })
  .strict();

export const updateProductImageAltInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    imageId: z.uuid("Imagem inválida."),
    alt: z
      .string()
      .trim()
      .min(1, "O texto alternativo (alt) é obrigatório.")
      .max(200, "O texto alternativo deve ter no máximo 200 caracteres."),
  })
  .strict();

export const deleteProductImageInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    imageId: z.uuid("Imagem inválida."),
  })
  .strict();

const optionalGtinSchema = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((val) => {
    if (!val) return null;
    return normalizeGtin(val);
  })
  .refine((val) => val === null || isValidGtin(val), {
    message:
      "EAN/GTIN inválido. Informe 8, 12, 13 ou 14 dígitos com dígito verificador válido.",
  });

const optionalSkuSchema = z
  .string()
  .trim()
  .max(64, "SKU deve ter no máximo 64 caracteres.")
  .nullable()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : null));

const optionalTrierCodeSchema = z
  .number()
  .int("Código Trier deve ser um número inteiro.")
  .positive("Código Trier deve ser positivo.")
  .nullable()
  .optional()
  .transform((val) => val ?? null);

// ---------------------------------------------------------------------------
// Category schemas (.strict() per action)
// ---------------------------------------------------------------------------

export const createCategoryInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Nome da categoria deve ter pelo menos 2 caracteres.")
      .max(120, "Nome da categoria deve ter no máximo 120 caracteres."),
    parentId: z.uuid("Categoria pai inválida.").nullable().optional().default(null),
    sort: z.number().int().min(0).max(9999).optional().default(0),
    sellable: z.boolean().optional().default(false),
    requiresReview: z.boolean().optional().default(false),
    published: z.boolean().optional().default(false),
  })
  .strict();

export type CreateCategoryInput = z.input<typeof createCategoryInputSchema>;

export const updateCategoryInputSchema = z
  .object({
    categoryId: z.uuid("Categoria inválida."),
    name: z
      .string()
      .trim()
      .min(2, "Nome da categoria deve ter pelo menos 2 caracteres.")
      .max(120, "Nome da categoria deve ter no máximo 120 caracteres."),
    parentId: z.uuid("Categoria pai inválida.").nullable().optional().default(null),
    sort: z.number().int().min(0).max(9999).optional().default(0),
    sellable: z.boolean().optional(),
    requiresReview: z.boolean().optional(),
    published: z.boolean().optional(),
  })
  .strict();

export type UpdateCategoryInput = z.input<typeof updateCategoryInputSchema>;

export const deleteCategoryInputSchema = z
  .object({
    categoryId: z.uuid("Categoria inválida."),
  })
  .strict();

// ---------------------------------------------------------------------------
// Brand schemas (.strict() per action)
// ---------------------------------------------------------------------------

export const createBrandInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Nome da marca deve ter pelo menos 2 caracteres.")
      .max(120, "Nome da marca deve ter no máximo 120 caracteres."),
  })
  .strict();

export type CreateBrandInput = z.input<typeof createBrandInputSchema>;

export const updateBrandInputSchema = z
  .object({
    brandId: z.uuid("Marca inválida."),
    name: z
      .string()
      .trim()
      .min(2, "Nome da marca deve ter pelo menos 2 caracteres.")
      .max(120, "Nome da marca deve ter no máximo 120 caracteres."),
  })
  .strict();

export type UpdateBrandInput = z.input<typeof updateBrandInputSchema>;

export const deleteBrandInputSchema = z
  .object({
    brandId: z.uuid("Marca inválida."),
  })
  .strict();

// ---------------------------------------------------------------------------
// Product schemas (.strict() per action — AC-10)
// ---------------------------------------------------------------------------

/**
 * `product.edit` creation schema: strictly forbids `priceCents`, `promo*`, and `status`.
 */
export const createProductInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, "O nome do produto deve ter pelo menos 3 caracteres.")
      .max(200, "O nome do produto deve ter no máximo 200 caracteres."),
    description: z
      .string()
      .trim()
      .max(5000, "A descrição deve ter no máximo 5000 caracteres.")
      .optional()
      .default(""),
    categoryId: z.uuid("Selecione uma categoria válida."),
    brandId: z.uuid("Marca inválida.").nullable().optional().default(null),
    ean: optionalGtinSchema,
    sku: optionalSkuSchema,
    trierCode: optionalTrierCodeSchema,
    maxPerCart: z
      .number()
      .int("Limite por carrinho deve ser um número inteiro.")
      .min(1, "Limite mínimo por carrinho é 1.")
      .max(99, "Limite máximo por carrinho é 99.")
      .optional()
      .default(10),
  })
  .strict();

export type CreateProductInput = z.input<typeof createProductInputSchema>;

/**
 * `product.edit` update schema: strictly forbids `priceCents`, `promo*`, and `status` (AC-10).
 */
export const updateProductInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    name: z
      .string()
      .trim()
      .min(3, "O nome do produto deve ter pelo menos 3 caracteres.")
      .max(200, "O nome do produto deve ter no máximo 200 caracteres."),
    description: z
      .string()
      .trim()
      .max(5000, "A descrição deve ter no máximo 5000 caracteres."),
    categoryId: z.uuid("Selecione uma categoria válida."),
    brandId: z.uuid("Marca inválida.").nullable().optional().default(null),
    ean: optionalGtinSchema,
    sku: optionalSkuSchema,
    trierCode: optionalTrierCodeSchema,
    maxPerCart: z
      .number()
      .int("Limite por carrinho deve ser um número inteiro.")
      .min(1, "Limite mínimo por carrinho é 1.")
      .max(99, "Limite máximo por carrinho é 99.")
      .optional()
      .default(10),
  })
  .strict();

export type UpdateProductInput = z.input<typeof updateProductInputSchema>;

/**
 * `product.edit_price` schema: strictly only price and promo fields (AC-6, AC-7).
 */
export const updateProductPriceInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    priceCents: z
      .number({ message: "Informe o preço em centavos." })
      .int("O preço deve ser um número inteiro em centavos (sem decimais).")
      .min(0, "O preço não pode ser negativo.")
      .max(100_000_000, "Preço acima do limite permitido."),
    promoPriceCents: z
      .number({ message: "Preço promocional inválido." })
      .int("O preço promocional deve ser um número inteiro em centavos.")
      .min(0, "O preço promocional não pode ser negativo.")
      .max(100_000_000, "Preço promocional acima do limite permitido.")
      .nullable()
      .optional()
      .default(null),
    promoStartsAt: z.coerce.date().nullable().optional().default(null),
    promoEndsAt: z.coerce.date().nullable().optional().default(null),
  })
  .strict();

export type UpdateProductPriceInput = z.input<
  typeof updateProductPriceInputSchema
>;

export const productIdInputSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
  })
  .strict();

export const listProductsFilterSchema = z.object({
  query: z.string().trim().max(200).optional(),
  status: z
    .enum(["draft", "published", "archived", "quarantined", "all"])
    .optional(),
  categoryId: z.uuid().optional(),
  brandId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export type ListProductsFilter = z.input<typeof listProductsFilterSchema>;

export {
  importColumnMappingSchema,
  importMappingPayloadSchema,
  quarantineDecisionInputSchema,
  type ImportBatchDto,
  type ImportBatchStats,
  type ImportBatchStatus,
  type ImportColumnMapping,
  type ImportMappingPayload,
  type ImportOptions,
  type ImportRowDto,
  type ImportRowStatus,
} from "./import-dto";

export {
  MAX_PUBLIC_LISTING_PAGE,
  MAX_SEARCH_QUERY_LENGTH,
  normalizePublicListingParams,
  resolveEffectivePrice,
  sanitizeSearchQuery,
  type PublicBrandDto,
  type PublicCategoryDto,
  type PublicProductCardDto,
  type PublicProductDetailDto,
  type PublicProductImageDto,
  type PublicProductListDto,
  type PublicProductSort,
  type PublicSitemapDataDto,
} from "./public-dto";
