import type { Metadata } from "next";
import Link from "next/link";
import { PublicPrivacyRequestForm } from "./PublicPrivacyRequestForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Solicitação de Privacidade (LGPD) — Santa Luzia Farmácias",
  description:
    "Solicite a exportação ou exclusão/anonimização dos seus dados pessoais conforme a LGPD.",
  robots: { index: false, follow: false },
};

export default function PublicPrivacyRequestPage() {
  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="font-display text-2xl font-bold text-ink">
            Direitos do Titular (LGPD)
          </h1>
          <p className="text-sm text-ink-muted">
            Se você fez um pedido sem conta ou deseja exercer seus direitos de
            exportação ou exclusão/anonimização de dados pessoais, informe seu
            e-mail abaixo. Enviaremos um link de confirmação de uso único
            (válido por 24 horas) para validar sua solicitação.
          </p>
        </div>

        <PublicPrivacyRequestForm />

        <div className="rounded-lg border border-brand-200 bg-brand-50/50 p-4 text-xs text-ink-muted space-y-1">
          <p>
            Caso você tenha conta ativa na loja online, também pode gerenciar
            seus consentimentos e solicitações em{" "}
            <Link
              href="/conta/privacidade"
              className="font-medium text-brand-700 underline underline-offset-2"
            >
              Minha conta → Privacidade
            </Link>
            .
          </p>
          <p>
            Consulte nossa{" "}
            <Link
              href="/privacidade"
              className="font-medium text-brand-700 underline underline-offset-2"
            >
              Política de Privacidade
            </Link>{" "}
            para informações sobre prazos, retenção fiscal e contato do
            encarregado (DPO).
          </p>
        </div>
      </div>
    </main>
  );
}
