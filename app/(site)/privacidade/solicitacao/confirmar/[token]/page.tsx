import type { Metadata } from "next";
import { ConfirmPrivacyRequestClient } from "./ConfirmPrivacyRequestClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirmar solicitação de privacidade — Santa Luzia Farmácias",
  description:
    "Confirmação de solicitação de direitos do titular (LGPD) nas Farmácias Santa Luzia.",
  robots: { index: false, follow: false },
};

export default async function ConfirmPublicPrivacyRequestPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="font-display text-2xl font-bold text-ink">
            Confirmar solicitação de privacidade
          </h1>
          <p className="text-sm text-ink-muted">
            Este link é de uso único e garante que a solicitação partiu do
            titular do e-mail informado.
          </p>
        </div>

        <ConfirmPrivacyRequestClient token={token} />
      </div>
    </main>
  );
}
