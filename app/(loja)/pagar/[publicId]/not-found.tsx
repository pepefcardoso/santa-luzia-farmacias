import Link from "next/link";

/**
 * Generic payment-link unavailable page (F3b-02 AC-2, AC-3, AC-5).
 * Intentionally identical for expired, revoked, wrong-scope, IDOR, or non-existent links.
 */
export default function PaymentLinkUnavailablePage() {
  return (
    <div className="mx-auto max-w-lg py-10">
      <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 text-center shadow-sm">
        <h1 className="font-display text-2xl font-bold text-ink">
          Link de pagamento indisponível
        </h1>
        <p className="text-sm leading-relaxed text-ink-muted">
          Este link de pagamento não está mais disponível, expirou ou foi
          substituído. Caso ainda deseje concluir seu pedido, entre em contato
          com a unidade da Santa Luzia Farmácias.
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-brand-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          >
            Voltar à página inicial
          </Link>
        </div>
      </section>
    </div>
  );
}
