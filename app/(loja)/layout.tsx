import type { Metadata } from "next";
import Link from "next/link";
import { getPublicStoreLegalInfo } from "@/modules/settings/queries";
import { CartProvider } from "./CartProvider";
import { MiniCartClient } from "./MiniCartClient";
import { UnitSelectorClient } from "./UnitSelectorClient";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default async function LojaLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const legal = await getPublicStoreLegalInfo();

  return (
    <CartProvider>
      <div className="flex min-h-screen flex-col bg-surface text-ink">
      <a
        href="#loja-conteudo"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-brand-700 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Pular para o conteúdo
      </a>

      <header className="sticky top-0 z-30 border-b border-brand-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-4">
            <Link
              href="/"
              className="font-display text-lg font-bold text-brand-800"
            >
              Santa Luzia Farmácias
            </Link>
            <nav aria-label="Navegação da loja" className="flex gap-3 text-sm">
              <Link
                href="/produtos"
                className="font-semibold text-ink hover:text-brand-700"
              >
                Produtos
              </Link>
            </nav>
          </div>

          <form
            action="/busca"
            method="GET"
            role="search"
            className="flex flex-1 max-w-sm items-center gap-2"
          >
            <input
              type="search"
              name="q"
              maxLength={80}
              aria-label="Buscar produtos"
              placeholder="Buscar perfumaria, higiene..."
              className="w-full rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-sm text-ink"
            />
            <button
              type="submit"
              className="rounded-lg bg-brand-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-800"
            >
              Buscar
            </button>
          </form>

          <div className="flex items-center gap-3">
            <UnitSelectorClient />
            <MiniCartClient />
          </div>
        </div>
      </header>

      <main
        id="loja-conteudo"
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl flex-1 px-4 py-6"
      >
        {children}
      </main>

      <footer className="border-t border-brand-200 bg-white py-6 text-center text-xs text-ink-muted">
        <div className="mx-auto max-w-6xl space-y-2 px-4">
          <p>
            {legal.legalName ? `${legal.legalName} ` : "Santa Luzia Farmácias "}
            {legal.cnpj ? `· CNPJ ${legal.cnpj} ` : ""}
            — Tubarão/SC · Venda online exclusiva de perfumaria, cosméticos,
            higiene e fraldas (sem medicamentos).
          </p>
          {legal.rtName || legal.rtCrf || legal.afe ? (
            <p>
              {legal.rtName ? `RT: ${legal.rtName}` : ""}
              {legal.rtCrf ? ` (CRF ${legal.rtCrf})` : ""}
              {legal.afe ? ` · AFE ${legal.afe}` : ""}
            </p>
          ) : null}
          <nav
            aria-label="Links legais"
            className="flex flex-wrap justify-center gap-4"
          >
            <Link href="/privacidade" className="hover:underline">
              Privacidade
            </Link>
            <Link href="/termos" className="hover:underline">
              Termos de uso
            </Link>
            <Link href="/trocas-e-devolucoes" className="hover:underline">
              Trocas e devoluções
            </Link>
            <Link href="/sobre-a-loja-online" className="hover:underline">
              Sobre a loja online
            </Link>
          </nav>
        </div>
      </footer>
    </div>
    </CartProvider>
  );
}
