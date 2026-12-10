import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { refreshActiveCardCspOrigins } from "@/app/_composition/payments-csp";
import { isErr } from "@/lib/result";
import { PUBLIC_ORDER_ID_REGEX } from "@/modules/orders/dto";
import {
  getPayPageOrderByViewer,
  resolvePaymentViewerContext,
} from "@/modules/orders/queries";
import {
  generatePixQrDataUrl,
  getCardPaymentConfigForOrder,
  getLatestOrderPaymentStatus,
  isOnlinePixAvailable,
} from "@/modules/payments/queries";
import { PayOrderClient, type InitialPaymentState } from "./PayOrderClient";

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
  let initialPayment: InitialPaymentState | null = null;

  // Keep the proxy's CSP snapshot of the active card provider warm (F3c-01 AC-6)
  void refreshActiveCardCspOrigins();

  const [latestRes, pixAvailable, cardConfig] = await Promise.all([
    getLatestOrderPaymentStatus(ctx.actor, order.orderId, {
      allowAccessLink: ctx.allowAccessLink,
    }),
    isOnlinePixAvailable(),
    getCardPaymentConfigForOrder(order.totalCents, order.orderId),
  ]);

  if (!isErr(latestRes) && latestRes.value) {
    const latest = latestRes.value;
    const qrDataUrl =
      latest.method === "pix" && latest.status === "PENDING" && latest.pixEmv
        ? await generatePixQrDataUrl(latest.pixEmv)
        : null;

    initialPayment = {
      paymentId: latest.paymentId,
      method: latest.method,
      status: latest.status,
      amountCents: latest.amountCents,
      pixEmv:
        latest.method === "pix" && latest.status === "PENDING"
          ? latest.pixEmv
          : null,
      qrDataUrl,
      pixExpiresAt: latest.pixExpiresAt,
      paidAt: latest.paidAt,
    };
  }

  const requestHeaders = await headers();
  const nonce = requestHeaders.get("x-nonce") ?? undefined;

  return (
    <PayOrderClient
      order={order}
      initialPayment={initialPayment}
      pixAvailable={pixAvailable}
      cardConfig={cardConfig}
      serverNowIso={new Date().toISOString()}
      cspNonce={nonce}
    />
  );
}
