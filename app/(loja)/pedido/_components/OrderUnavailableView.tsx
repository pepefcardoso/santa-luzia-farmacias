import Link from "next/link";

export function OrderUnavailableView() {
  return (
    <section className="mx-auto max-w-lg rounded-xl border border-brand-200 bg-white p-8 text-center shadow-sm space-y-4">
      <h1 className="font-display text-2xl font-bold text-ink">
        Pedido indisponível
      </h1>
      <p className="text-sm text-ink-muted">
        Este link de acompanhamento é inválido, expirou ou você não tem
        permissão para visualizar este pedido neste navegador.
      </p>
      <p className="text-xs text-ink-muted">
        Verifique o e-mail mais recente enviado pela farmácia ou entre em
        contato com a unidade escolhida.
      </p>
      <div className="pt-2">
        <Link
          href="/"
          className="inline-block rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800"
        >
          Voltar para a página inicial
        </Link>
      </div>
    </section>
  );
}
