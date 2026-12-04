"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import {
  approveQuarantinedProduct,
  rejectQuarantinedProduct,
} from "@/modules/catalog/commands";
import { withStaffAction } from "@/modules/identity/commands";

const decisionFormSchema = z
  .object({
    productId: z.uuid("Produto inválido."),
    note: z.string().trim().max(300).optional().default(""),
  })
  .strict();

export const approveQuarantinedProductAction = withStaffAction(
  "product.approve_quarantine",
  decisionFormSchema,
  async ({ actor, input }) => {
    const res = await approveQuarantinedProduct(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/produtos/quarentena");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "product", audit: false },
);

export const rejectQuarantinedProductAction = withStaffAction(
  "product.approve_quarantine",
  decisionFormSchema,
  async ({ actor, input }) => {
    const res = await rejectQuarantinedProduct(actor, input);
    if (isOk(res)) {
      revalidatePath("/admin/produtos/quarentena");
      revalidatePath("/admin/produtos");
    }
    return res;
  },
  { entityType: "product", audit: false },
);
