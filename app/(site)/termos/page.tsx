import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Termos de Uso — Farmácias Santa Luzia",
  robots: { index: false, follow: false },
};

export default function TermosPage() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-12 text-ink">
      <h1 className="font-display text-2xl font-bold">Termos de Uso</h1>
      <p className="mt-3 text-sm text-ink-muted">
        Versão preliminar (<code>draft-0</code>) — documento em elaboração. Os
        termos definitivos e a política de trocas serão publicados antes da
        abertura da loja online (F2-08).
      </p>
      <p className="mt-4 text-sm">
        <Link href="/" className="text-brand-700 underline">
          Voltar para a página inicial
        </Link>
      </p>
    </main>
  );
}
