"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { err, isOk, ok } from "@/lib/result";
import { withPublicAction } from "@/modules/identity/commands";
import { cancelOrderByViewer } from "@/modules/orders/commands";
import { PUBLIC_ORDER_ID_REGEX } from "@/modules/orders/dto";
import { getOrderViewer } from "@/modules/orders/queries";

const cancelViewerOrderFormSchema = z
  .object({
    publicId: z.string().regex(PUBLIC_ORDER_ID_REGEX, "Pedido inválido."),
  })
  .strict();

export const cancelOrderByViewerAction = withPublicAction(
  cancelViewerOrderFormSchema,
  async ({ input }) => {
    const viewer = await getOrderViewer(input.publicId);
    if (!viewer) {
      return err({ code: "NotFound", message: "Pedido indisponível." });
    }

    const res = await cancelOrderByViewer(viewer, input.publicId);
    if (isOk(res)) {
      revalidatePath(`/pedido/${input.publicId}`);
      return ok({ status: res.value.status });
    }
    return res;
  },
  {
    rateLimit: {
      key: ({ input, clientIp }) =>
        `cancel_order:${input.publicId}:${clientIp}`,
      limit: 5,
      windowSeconds: 600,
    },
  },
);
