import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import { getStaffSessionState } from "@/modules/identity/queries";
import {
  FULFILLMENT_TYPE_LABELS_PT,
  PAYMENT_MODE_LABELS_PT,
} from "@/modules/orders/dto";
import { getStaffOrderDetail } from "@/modules/orders/queries";
import { PrintPickingListButton } from "./PrintPickingListButton";

export const dynamic = "force-dynamic";

export default async function OrderPickingListPage({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;

  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect(
      `/admin/login?next=${encodeURIComponent(`/admin/pedidos/${number}/separacao`)}`,
    );
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const detailRes = await getStaffOrderDetail(state.actor, number);
  if (isErr(detailRes)) {
    if (detailRes.error.code === "NotFound") {
      notFound();
    }
    redirect("/admin/pedidos");
  }

  const order = detailRes.value;
  const activeItems = order.items.filter((i) => i.quantity > 0);
  const removedItems = order.items.filter((i) => i.quantity === 0);
  const totalUnits = activeItems.reduce((sum, i) => sum + i.quantity, 0);

  return (
    <div className="min-h-screen bg-white text-ink">
      <div className="mx-auto max-w-3xl px-4 py-6 print:max-w-none print:p-0">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-brand-200 pb-4 print:hidden">
          <Link
            href={`/admin/pedidos/${order.number}`}
            className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-700 hover:underline"
          >
            ← Voltar ao pedido {order.number}
          </Link>
          <PrintPickingListButton />
        </div>

        <main id="picking-list-content" className="space-y-6">
          <header className="border-b-2 border-ink pb-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  Santa Luzia Farmácias · Lista de Separação
                </p>
                <h1 className="font-display text-2xl font-bold text-ink">
                  Pedido {order.number}
                </h1>
              </div>
              <div className="text-right text-sm">
                <p className="font-semibold text-ink">{order.unitName}</p>
                <p className="text-ink-muted">
                  Criado em {formatDateTimeBr(new Date(order.createdAt))}
                </p>
              </div>
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-ink-muted">Cliente</dt>
                <dd className="font-semibold text-ink">{order.contact.name}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Status</dt>
                <dd className="font-semibold text-ink">{order.statusLabel}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Modalidade</dt>
                <dd className="font-semibold text-ink">
                  {FULFILLMENT_TYPE_LABELS_PT[order.fulfillmentType]} ·{" "}
                  {PAYMENT_MODE_LABELS_PT[order.paymentMode]}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Total de unidades</dt>
                <dd className="font-semibold text-ink">
                  {totalUnits} ({activeItems.length}{" "}
                  {activeItems.length === 1 ? "item" : "itens"})
                </dd>
              </div>
            </dl>
          </header>

          {order.customerNote && (
            <section className="rounded-lg border border-brand-200 p-3 text-sm">
              <p className="text-xs font-semibold uppercase text-ink-muted">
                Observação do cliente
              </p>
              <p className="mt-1 text-ink">{order.customerNote}</p>
            </section>
          )}

          <section aria-label="Itens para separar">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">
                Itens e quantidades atuais do pedido {order.number} para separação
              </caption>
              <thead>
                <tr className="border-b-2 border-ink text-xs uppercase text-ink-muted">
                  <th scope="col" className="py-2 pr-3">
                    Conf.
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Produto
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    EAN
                  </th>
                  <th scope="col" className="py-2 text-right">
                    Qtd. atual
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-200">
                {activeItems.map((item) => (
                  <tr key={item.id}>
                    <td className="py-3 pr-3 align-top">
                      <span
                        aria-hidden="true"
                        className="inline-block h-4 w-4 rounded border border-ink"
                      />
                    </td>
                    <td className="py-3 pr-3 align-top">
                      <p className="font-semibold text-ink">
                        {item.nameSnapshot}
                      </p>
                      {item.trierCodeSnapshot && (
                        <p className="text-xs text-ink-muted">
                          Cód. Trier: {item.trierCodeSnapshot}
                        </p>
                      )}
                      {item.quantity !== item.originalQuantity && (
                        <p className="text-xs text-ink-muted">
                          Ajustado de {item.originalQuantity} para{" "}
                          {item.quantity}
                        </p>
                      )}
                    </td>
                    <td className="py-3 pr-3 align-top font-mono text-xs text-ink">
                      {item.eanSnapshot ?? "—"}
                    </td>
                    <td className="py-3 text-right align-top font-display text-base font-bold text-ink">
                      {item.quantity}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {removedItems.length > 0 && (
            <section
              aria-label="Itens removidos ou indisponíveis"
              className="rounded-lg border border-brand-200 p-3 text-xs text-ink-muted"
            >
              <p className="font-semibold text-ink">
                Itens removidos / indisponíveis (não separar):
              </p>
              <ul className="mt-1 list-disc pl-5">
                {removedItems.map((item) => (
                  <li key={item.id}>
                    {item.nameSnapshot} (EAN: {item.eanSnapshot ?? "—"}) — qtd.
                    original: {item.originalQuantity} → 0
                  </li>
                ))}
              </ul>
            </section>
          )}

          <footer className="border-t border-brand-200 pt-4 text-xs text-ink-muted">
            <p>
              Revisão #{order.revision} · Conferido por: ________________________
              · Horário: ____:____
            </p>
          </footer>
        </main>
      </div>
    </div>
  );
}
