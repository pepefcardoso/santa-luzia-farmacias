"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import {
  createCategory,
  deleteCategory,
  updateCategory,
} from "@/modules/catalog/commands";
import { withStaffAction } from "@/modules/identity/commands";

const boolFromForm = z
  .union([z.boolean(), z.enum(["true", "false", "on", ""])])
  .optional()
  .transform((v) => v === true || v === "true" || v === "on");

const optionalUuid = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : null))
  .refine((v) => v === null || z.uuid().safeParse(v).success, {
    message: "Categoria pai inválida.",
  });

const createCategoryFormSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    parentId: optionalUuid,
    sort: z.coerce.number().int().min(0).max(9999).optional().default(0),
    sellable: boolFromForm,
    requiresReview: boolFromForm,
    published: boolFromForm,
  })
  .strict();

export const createCategoryAction = withStaffAction(
  "catalog.manage_taxonomy",
  createCategoryFormSchema,
  async ({ actor, input }) => {
    const res = await createCategory(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/categorias");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "category", audit: false },
);

const updateCategoryFormSchema = z
  .object({
    categoryId: z.uuid("Categoria inválida."),
    name: z.string().trim().min(2).max(120),
    parentId: optionalUuid,
    sort: z.coerce.number().int().min(0).max(9999).optional().default(0),
    sellable: boolFromForm,
    requiresReview: boolFromForm,
    published: boolFromForm,
  })
  .strict();

export const updateCategoryAction = withStaffAction(
  "catalog.manage_taxonomy",
  updateCategoryFormSchema,
  async ({ actor, input }) => {
    const res = await updateCategory(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/categorias");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "category", audit: false },
);

const deleteCategoryFormSchema = z
  .object({
    categoryId: z.uuid("Categoria inválida."),
  })
  .strict();

export const deleteCategoryAction = withStaffAction(
  "catalog.manage_taxonomy",
  deleteCategoryFormSchema,
  async ({ actor, input }) => {
    const res = await deleteCategory(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/categorias");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "category", audit: false },
);
