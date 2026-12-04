import Link from "next/link";
import type { LegalDocumentStatus } from "@/lib/legal-documents";

interface LegalPageShellProps {
  title: string;
  version?: string;
  status?: LegalDocumentStatus;
  hasPlaceholders?: boolean;
  children: React.ReactNode;
}

export function LegalPageShell({
  title,
  version,
  status,
  hasPlaceholders,
  children,
}: LegalPageShellProps) {
  const isDraft = status === "draft" || hasPlaceholders === true;

  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink">
      <a
        href="#conteudo-legal"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-brand-700 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Pular para o conteúdo
      </a>

      <header className="border-b border-brand-200 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <Link
            href="/"
            className="font-display text-lg font-bold text-brand-800"
          >
            Santa Luzia Farmácias
          </Link>
          <nav
            aria-label="Documentos legais"
            className="flex flex-wrap gap-4 text-sm text-ink-muted"
          >
            <Link href="/privacidade" className="hover:text-brand-700 hover:underline">
              Privacidade
            </Link>
            <Link href="/termos" className="hover:text-brand-700 hover:underline">
              Termos de uso
            </Link>
            <Link
              href="/trocas-e-devolucoes"
              className="hover:text-brand-700 hover:underline"
            >
              Trocas e devoluções
            </Link>
            <Link
              href="/sobre-a-loja-online"
              className="hover:text-brand-700 hover:underline"
            >
              Sobre a loja online
            </Link>
          </nav>
        </div>
      </header>

      <main
        id="conteudo-legal"
        tabIndex={-1}
        className="mx-auto w-full max-w-4xl flex-1 px-4 py-10"
      >
        <div className="border-b border-brand-200 pb-4">
          <h1 className="font-display text-3xl font-bold text-ink">{title}</h1>
          {version ? (
            <p className="mt-2 text-xs text-ink-muted">
              Versão do documento: <code>{version}</code>
              {isDraft ? " · Rascunho sujeito a revisão jurídica" : ""}
            </p>
          ) : null}
        </div>

        <article className="mt-6 space-y-6 text-sm leading-relaxed text-ink">
          {children}
        </article>
      </main>

      <footer className="border-t border-brand-200 bg-white py-6 text-center text-xs text-ink-muted">
        <div className="mx-auto max-w-4xl space-y-2 px-4">
          <p>
            Santa Luzia Farmácias — Tubarão/SC · Venda online exclusiva de
            perfumaria, cosméticos, higiene e fraldas (sem medicamentos).
          </p>
          <p>
            <Link href="/" className="text-brand-700 hover:underline">
              Voltar à página inicial
            </Link>
          </p>
        </div>
      </footer>
    </div>
  );
}
