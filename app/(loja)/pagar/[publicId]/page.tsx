import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isErr } from "@/lib/result";
import { PUBLIC_ORDER_ID_REGEX } from "@/modules/orders/dto";
import {
  getPayPageOrderByViewer,
  resolvePaymentViewerContext,
} from "@/modules/orders/queries";
import {
  generatePixQrDataUrl,
  getLatestOrderPaymentStatus,
} from "@/modules/payments/queries";
import { PayOrderClient, type InitialPixPayment } from "./PayOrderClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Pagamento — Santa Luzia Farmácias",
  robots: { index: false, follow: false },
};

export default async function PagarPedidoPage({
  params,
}: {
  params: Promise<{ publicId: string }>;
}) {
  const { publicId } = await params;

  if (!PUBLIC_ORDER_ID_REGEX.test(publicId)) {
    notFound();
  }

  const ctx = await resolvePaymentViewerContext(publicId);
  if (!ctx || !ctx.viewer.scopes.includes("pay")) {
    notFound();
  }

  const orderRes = await getPayPageOrderByViewer(publicId, ctx.viewer);
  if (isErr(orderRes)) {
    notFound();
  }

  const order = orderRes.value;
  let initialPayment: InitialPixPayment | null = null;

  const latestRes = await getLatestOrderPaymentStatus(
    ctx.actor,
    order.orderId,
    { allowAccessLink: ctx.allowAccessLink },
  );

  if (!isErr(latestRes) && latestRes.value) {
    const latest = latestRes.value;
    const qrDataUrl =
      latest.status === "PENDING" && latest.pixEmv
        ? await generatePixQrDataUrl(latest.pixEmv)
        : null;

    initialPayment = {
      paymentId: latest.paymentId,
      status: latest.status,
      amountCents: latest.amountCents,
      pixEmv: latest.status === "PENDING" ? latest.pixEmv : null,
      qrDataUrl,
      pixExpiresAt: latest.pixExpiresAt,
      paidAt: latest.paidAt,
    };
  }

  return (
    <PayOrderClient
      order={order}
      initialPayment={initialPayment}
      serverNowIso={new Date().toISOString()}
    />
  );
}
