"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import {
  createBrand,
  deleteBrand,
  updateBrand,
} from "@/modules/catalog/commands";
import { withStaffAction } from "@/modules/identity/commands";

const createBrandFormSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
  })
  .strict();

export const createBrandAction = withStaffAction(
  "catalog.manage_taxonomy",
  createBrandFormSchema,
  async ({ actor, input }) => {
    const res = await createBrand(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/marcas");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "brand", audit: false },
);

const updateBrandFormSchema = z
  .object({
    brandId: z.uuid("Marca inválida."),
    name: z.string().trim().min(2).max(120),
  })
  .strict();

export const updateBrandAction = withStaffAction(
  "catalog.manage_taxonomy",
  updateBrandFormSchema,
  async ({ actor, input }) => {
    const res = await updateBrand(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/marcas");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "brand", audit: false },
);

const deleteBrandFormSchema = z
  .object({
    brandId: z.uuid("Marca inválida."),
  })
  .strict();

export const deleteBrandAction = withStaffAction(
  "catalog.manage_taxonomy",
  deleteBrandFormSchema,
  async ({ actor, input }) => {
    const res = await deleteBrand(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/marcas");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "brand", audit: false },
);
