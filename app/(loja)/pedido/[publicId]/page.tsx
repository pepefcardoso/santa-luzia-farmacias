import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import { formatDeliverySlotLabel } from "@/modules/fulfillment/dto";
import { PUBLIC_ORDER_ID_REGEX } from "@/modules/orders/dto";
import {
  getOrderViewer,
  getPublicOrderByViewer,
} from "@/modules/orders/queries";
import { OrderAutoRefreshClient } from "./OrderAutoRefreshClient";
import { OrderCancelButton } from "./OrderCancelButton";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Acompanhar pedido — Santa Luzia Farmácias",
  robots: { index: false, follow: false },
};

export default async function PedidoPublicoPage({
  params,
}: {
  params: Promise<{ publicId: string }>;
}) {
  const { publicId } = await params;

  if (!PUBLIC_ORDER_ID_REGEX.test(publicId)) {
    notFound();
  }

  const viewer = await getOrderViewer(publicId);
  if (!viewer) {
    notFound();
  }

  const res = await getPublicOrderByViewer(publicId, viewer);
  if (isErr(res)) {
    notFound();
  }

  const order = res.value;
  const waDigits = order.unit.whatsapp.replace(/\D/g, "");
  const waHref =
    waDigits.length >= 10
      ? `https://wa.me/${waDigits.startsWith("55") ? waDigits : `55${waDigits}`}`
      : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <OrderAutoRefreshClient isTerminal={order.isTerminal} />

      <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase text-ink-muted">
              Acompanhamento do pedido
            </p>
            <h1 className="font-display text-2xl font-bold text-ink">
              Pedido {order.number}
            </h1>
          </div>
          <Badge tone={order.isTerminal ? "neutral" : "brand"}>
            {order.statusLabel}
          </Badge>
        </div>

        <p className="text-xs text-ink-muted">
          Realizado em {formatDateTimeBr(new Date(order.createdAt))} ·{" "}
          {order.fulfillmentType === "delivery"
            ? "Entrega em domicílio"
            : "Retirada na loja"}{" "}
          ·{" "}
          {order.paymentMode === "online"
            ? "Pagamento online"
            : "Pagamento na retirada"}
        </p>

        {order.status === "AWAITING_PAYMENT" &&
          viewer.scopes.includes("pay") && (
            <div className="pt-2">
              <Link
                href={`/pagar/${order.publicId}`}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-brand-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
              >
                Pagar agora com Pix
              </Link>
            </div>
          )}

        {order.canCancel && (
          <div className="pt-2">
            <OrderCancelButton publicId={order.publicId} />
          </div>
        )}
      </section>

      <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-4">
        <h2 className="font-display text-base font-bold text-ink">
          Linha do tempo
        </h2>
        <ol className="space-y-3 border-l-2 border-brand-200 pl-4">
          {order.timeline.map((step, idx) => (
            <li key={`${step.status}-${idx}`} className="space-y-0.5">
              <p className="text-sm font-semibold text-ink">{step.label}</p>
              <p className="text-xs text-ink-muted">
                {formatDateTimeBr(new Date(step.createdAt))}
              </p>
            </li>
          ))}
        </ol>
      </section>

      <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-4">
        <h2 className="font-display text-base font-bold text-ink">
          Itens do pedido
        </h2>
        <ul className="divide-y divide-brand-100">
          {order.items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
            >
              <div>
                <p className="font-medium text-ink">{item.nameSnapshot}</p>
                <p className="text-xs text-ink-muted">
                  Qtd: {item.quantity} × {formatBrl(cents(item.unitPriceCents))}
                  {item.quantity !== item.originalQuantity
                    ? ` (solicitado originalmente: ${item.originalQuantity})`
                    : ""}
                </p>
                {item.unavailableReasonLabel && (
                  <p className="text-xs text-amber-800">
                    Ajuste: {item.unavailableReasonLabel}
                  </p>
                )}
              </div>
              <p className="font-semibold text-ink">
                {formatBrl(cents(item.lineTotalCents))}
              </p>
            </li>
          ))}
        </ul>

        <div className="border-t border-brand-200 pt-3 space-y-1.5 text-sm">
          {order.fulfillmentType === "delivery" && (
            <>
              <div className="flex items-center justify-between text-ink-muted">
                <span>Subtotal</span>
                <span>{formatBrl(cents(order.subtotalCents))}</span>
              </div>
              <div className="flex items-center justify-between text-ink-muted">
                <span>Frete</span>
                <span>
                  {order.shippingCents === 0
                    ? "Grátis"
                    : formatBrl(cents(order.shippingCents))}
                </span>
              </div>
            </>
          )}
          <div className="flex items-center justify-between text-base font-bold text-ink">
            <span>Total</span>
            <span>{formatBrl(cents(order.totalCents))}</span>
          </div>
        </div>
      </section>

      {order.fulfillmentType === "delivery" ? (
        <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-2">
          <h2 className="font-display text-base font-bold text-ink">
            Entrega em domicílio
          </h2>
          {order.deliveryAddressMasked && (
            <p className="text-sm font-medium text-ink">
              Endereço (parcial): {order.deliveryAddressMasked}
            </p>
          )}
          {order.deliverySlotStart && order.deliverySlotEnd && (
            <p className="text-xs text-ink-muted">
              Janela agendada:{" "}
              <strong className="text-ink">
                {formatDeliverySlotLabel(
                  order.deliverySlotStart,
                  order.deliverySlotEnd,
                )}
              </strong>
            </p>
          )}
          <p className="text-xs text-ink-muted">
            Frete:{" "}
            <strong className="text-ink">
              {order.shippingCents === 0
                ? "Grátis"
                : formatBrl(cents(order.shippingCents))}
            </strong>{" "}
            · Unidade responsável: {order.unit.name}
          </p>
          <div className="flex flex-wrap gap-3 pt-2 text-xs">
            {order.unit.phone && (
              <span className="text-ink">Telefone: {order.unit.phone}</span>
            )}
            {waHref && (
              <a
                href={waHref}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-brand-700 underline"
              >
                Falar pelo WhatsApp da unidade
              </a>
            )}
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-2">
          <h2 className="font-display text-base font-bold text-ink">
            Retirada na unidade
          </h2>
          <p className="text-sm font-medium text-ink">{order.unit.name}</p>
          {order.unit.addressLine && (
            <p className="text-xs text-ink-muted">
              {order.unit.addressLine}
              {order.unit.neighborhood ? ` — ${order.unit.neighborhood}` : ""},{" "}
              {order.unit.city}/{order.unit.state}
            </p>
          )}
          <p className="text-xs text-ink-muted">
            Após a confirmação, seu pedido fica reservado por até{" "}
            <strong>{order.pickupHoldHours} horas</strong> para retirada.
          </p>
          <div className="flex flex-wrap gap-3 pt-2 text-xs">
            {order.unit.phone && (
              <span className="text-ink">Telefone: {order.unit.phone}</span>
            )}
            {waHref && (
              <a
                href={waHref}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-brand-700 underline"
              >
                Falar pelo WhatsApp da unidade
              </a>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
