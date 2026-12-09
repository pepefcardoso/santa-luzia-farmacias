import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import { formatDeliverySlotLabel } from "@/modules/fulfillment/dto";
import { getStaffSessionState } from "@/modules/identity/queries";
import { getStaffDeliverySheet } from "@/modules/orders/queries";
import { PrintDeliverySheetButton } from "./PrintDeliverySheetButton";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Ficha de entrega",
  robots: { index: false, follow: false },
};

export default async function OrderDeliverySheetPage({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;

  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect(
      `/admin/login?next=${encodeURIComponent(`/admin/pedidos/${number}/entrega`)}`,
    );
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const sheetRes = await getStaffDeliverySheet(state.actor, number);
  if (isErr(sheetRes)) {
    if (sheetRes.error.code === "NotFound") {
      notFound();
    }
    redirect("/admin/entregas");
  }

  const sheet = sheetRes.value;
  const slotLabel =
    sheet.deliverySlotStart && sheet.deliverySlotEnd
      ? formatDeliverySlotLabel(sheet.deliverySlotStart, sheet.deliverySlotEnd)
      : "Janela não informada";

  return (
    <div className="min-h-screen bg-white text-ink">
      <div className="mx-auto max-w-2xl px-4 py-6 print:max-w-none print:p-0">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-brand-200 pb-4 print:hidden">
          <div className="flex flex-wrap items-center gap-4">
            <Link
              href={`/admin/pedidos/${sheet.number}`}
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-700 hover:underline"
            >
              ← Voltar ao pedido {sheet.number}
            </Link>
            <Link
              href="/admin/entregas"
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-ink-muted hover:text-ink hover:underline"
            >
              Painel de entregas
            </Link>
          </div>
          <PrintDeliverySheetButton />
        </div>

        <main id="delivery-sheet-content" className="space-y-5">
          <header className="border-b-2 border-ink pb-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  Santa Luzia Farmácias · Ficha de Entrega
                </p>
                <h1 className="font-display text-2xl font-bold text-ink">
                  Pedido {sheet.number}
                </h1>
              </div>
              <div className="text-right text-sm">
                <p className="font-semibold text-ink">{sheet.unitName}</p>
                {sheet.paidOnline && (
                  <p className="mt-1 inline-block rounded border border-ink px-2 py-0.5 text-xs font-bold uppercase text-ink">
                    Pago online — não cobrar na entrega
                  </p>
                )}
              </div>
            </div>

            <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold uppercase text-ink-muted">
                  Janela de entrega
                </dt>
                <dd className="mt-0.5 font-semibold text-ink">{slotLabel}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase text-ink-muted">
                  Volumes / quantidade de itens
                </dt>
                <dd className="mt-0.5 font-semibold text-ink">
                  {sheet.totalUnits}{" "}
                  {sheet.totalUnits === 1 ? "unidade" : "unidades"} (
                  {sheet.itemLinesCount}{" "}
                  {sheet.itemLinesCount === 1 ? "item" : "itens"})
                </dd>
              </div>
            </dl>
          </header>

          <section
            aria-labelledby="delivery-address-heading"
            className="rounded-lg border border-ink/30 p-4"
          >
            <h2
              id="delivery-address-heading"
              className="text-xs font-semibold uppercase tracking-wide text-ink-muted"
            >
              Endereço de entrega
            </h2>
            <p className="mt-1 text-base font-bold text-ink">
              {sheet.addressLine1}
            </p>
            {sheet.addressLine2 && (
              <p className="mt-0.5 text-sm text-ink">{sheet.addressLine2}</p>
            )}
            {sheet.addressReference && (
              <p className="mt-2 text-sm text-ink">
                <span className="font-semibold">Referência:</span>{" "}
                {sheet.addressReference}
              </p>
            )}
          </section>

          <section
            aria-labelledby="delivery-contact-heading"
            className="rounded-lg border border-ink/30 p-4"
          >
            <h2
              id="delivery-contact-heading"
              className="text-xs font-semibold uppercase tracking-wide text-ink-muted"
            >
              Destinatário e contato
            </h2>
            <dl className="mt-2 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-ink-muted">Nome</dt>
                <dd className="font-semibold text-ink">{sheet.contactName}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Telefone</dt>
                <dd className="font-semibold text-ink">{sheet.contactPhone}</dd>
              </div>
            </dl>

            {(sheet.googleMapsUrl || sheet.whatsappUrl) && (
              <div className="mt-4 flex flex-wrap gap-3 print:hidden">
                {sheet.googleMapsUrl && (
                  <a
                    href={sheet.googleMapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-brand-700 bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800"
                  >
                    Abrir no mapa
                  </a>
                )}
                {sheet.whatsappUrl && (
                  <a
                    href={sheet.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-brand-300 bg-white px-4 py-2 text-sm font-semibold text-brand-800 hover:bg-brand-50"
                  >
                    Falar no WhatsApp
                  </a>
                )}
              </div>
            )}
          </section>

          {(sheet.customerNote ||
            sheet.dispatchNote ||
            sheet.deliveryAttemptNotes.length > 0) && (
            <section
              aria-labelledby="delivery-notes-heading"
              className="space-y-3 rounded-lg border border-ink/30 p-4 text-sm"
            >
              <h2
                id="delivery-notes-heading"
                className="text-xs font-semibold uppercase tracking-wide text-ink-muted"
              >
                Observações para a entrega
              </h2>
              {sheet.customerNote && (
                <div>
                  <p className="text-xs font-semibold text-ink-muted">
                    Observação do cliente
                  </p>
                  <p className="mt-0.5 text-ink">{sheet.customerNote}</p>
                </div>
              )}
              {sheet.dispatchNote && (
                <div>
                  <p className="text-xs font-semibold text-ink-muted">
                    Observação da equipe / entregador
                  </p>
                  <p className="mt-0.5 text-ink">{sheet.dispatchNote}</p>
                </div>
              )}
              {sheet.deliveryAttemptNotes.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-ink-muted">
                    Tentativas anteriores
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-ink">
                    {sheet.deliveryAttemptNotes.map((attempt) => (
                      <li key={attempt.attemptNumber}>
                        <strong>Tentativa #{attempt.attemptNumber}</strong> (
                        {formatDateTimeBr(new Date(attempt.createdAt))}):{" "}
                        {attempt.note}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          <footer className="border-t border-ink/30 pt-4 text-xs text-ink-muted">
            <p>
              Entregue em: ___/___/_____ às ___:___ · Recebido por:
              ________________________________________
            </p>
          </footer>
        </main>
      </div>
    </div>
  );
}
