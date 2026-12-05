"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isOk } from "@/lib/result";
import { withStaffAction } from "@/modules/identity/commands";
import { requestRefund, retryRefund } from "@/modules/payments/commands";

const ORDER_NUMBER_SCHEMA = z
  .string()
  .trim()
  .regex(/^SL-\d{6,}$/, "Número de pedido inválido.");

const requestRefundFormSchema = z.object({
  orderId: z.uuid("Pedido inválido."),
  orderNumber: ORDER_NUMBER_SCHEMA,
  unitId: z.uuid("Unidade inválida."),
  amountCents: z
    .number()
    .int("Valor inválido.")
    .positive("O valor do reembolso deve ser maior que zero."),
  reason: z
    .string()
    .trim()
    .min(3, "Informe o motivo do reembolso (mínimo 3 caracteres).")
    .max(200, "Motivo do reembolso muito longo."),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

export const requestRefundAction = withStaffAction(
  "payment.refund",
  requestRefundFormSchema,
  async ({ actor, input }) => {
    const res = await requestRefund(actor, {
      orderId: input.orderId,
      amountCents: input.amountCents,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    });
    if (isOk(res)) {
      revalidatePath(`/admin/pedidos/${input.orderNumber}`);
      revalidatePath("/admin/pedidos");
      revalidatePath("/admin/pagamentos/pendencias");
    }
    return res;
  },
  {
    entityType: "refund",
    getEntityId: (input) => input.orderId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const retryRefundFormSchema = z.object({
  refundId: z.uuid("Reembolso inválido."),
  unitId: z.uuid("Unidade inválida."),
  orderNumber: ORDER_NUMBER_SCHEMA.optional(),
});

export const retryRefundAction = withStaffAction(
  "payment.refund",
  retryRefundFormSchema,
  async ({ actor, input }) => {
    const res = await retryRefund(actor, {
      refundId: input.refundId,
    });
    if (isOk(res)) {
      if (input.orderNumber) {
        revalidatePath(`/admin/pedidos/${input.orderNumber}`);
      }
      revalidatePath("/admin/pedidos");
      revalidatePath("/admin/pagamentos/pendencias");
    }
    return res;
  },
  {
    entityType: "refund",
    getEntityId: (input) => input.refundId,
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);
