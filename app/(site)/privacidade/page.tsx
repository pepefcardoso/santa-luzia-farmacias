import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Política de Privacidade — Farmácias Santa Luzia",
  robots: { index: false, follow: false },
};

export default function PrivacidadePage() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-12 text-ink">
      <h1 className="font-display text-2xl font-bold">
        Política de Privacidade
      </h1>
      <p className="mt-3 text-sm text-ink-muted">
        Versão preliminar (<code>draft-0</code>) — documento em elaboração. O
        texto definitivo aprovado pelo jurídico será publicado antes da abertura
        da loja online (F2-08).
      </p>
      <p className="mt-4 text-sm">
        Se você já possui conta, gerencie seus consentimentos ou solicite
        exportação/exclusão em{" "}
        <Link href="/conta/privacidade" className="text-brand-700 underline">
          Minha conta → Privacidade
        </Link>
        .
      </p>
    </main>
  );
}
