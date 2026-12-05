"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Button, Toast } from "@/app/_ui";
import { confirmPublicPrivacyRequestAction } from "../../actions";

export function ConfirmPrivacyRequestClient({ token }: { token: string }) {
  const [status, setStatus] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleConfirm() {
    setStatus(null);
    startTransition(async () => {
      const res = await confirmPublicPrivacyRequestAction({ token });
      if (res.ok) {
        setConfirmed(true);
        setStatus({ tone: "brand", message: res.value.message });
      } else {
        setStatus({ tone: "danger", message: res.error.message });
      }
    });
  }

  return (
    <div className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
      <p className="text-sm text-ink-muted">
        Clique no botão abaixo para confirmar seu e-mail e encaminhar sua
        solicitação de privacidade (LGPD) para atendimento pela nossa equipe.
      </p>

      {status && (
        <div role="status" aria-live="polite">
          <Toast tone={status.tone} message={status.message} />
        </div>
      )}

      {!confirmed ? (
        <Button
          type="button"
          onClick={handleConfirm}
          disabled={isPending}
          className="min-h-11 w-full"
        >
          {isPending ? "Confirmando..." : "Confirmar solicitação"}
        </Button>
      ) : (
        <Link
          href="/privacidade"
          className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-brand-300 bg-brand-50 px-4 py-2 text-sm font-medium text-brand-800 hover:bg-brand-100"
        >
          Voltar à Política de Privacidade
        </Link>
      )}
    </div>
  );
}
