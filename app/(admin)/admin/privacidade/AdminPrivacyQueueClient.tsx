"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, FormField, Input, Toast } from "@/app/_ui";
import { formatDateTimeBr } from "@/lib/time";
import type { AdminPrivacyRequestDto } from "@/modules/privacy/dto";
import {
  executePrivacyErasureAction,
  generatePrivacyExportAction,
  rejectPrivacyRequestAction,
} from "./actions";

const STATUS_LABELS: Record<AdminPrivacyRequestDto["status"], string> = {
  pending_verification: "Aguardando verificação",
  open: "Aberta",
  in_progress: "Em andamento",
  done: "Concluída",
  rejected: "Rejeitada",
};

const TYPE_LABELS: Record<AdminPrivacyRequestDto["type"], string> = {
  export: "Exportação de dados",
  erasure: "Exclusão / anonimização",
};

function triggerSingleJsonDownload(filename: string, payload: unknown) {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function PrivacyRequestCard({ item }: { item: AdminPrivacyRequestDto }) {
  const router = useRouter();
  const [verificationMethod, setVerificationMethod] = useState(
    item.verifiedAt
      ? "e-mail confirmado por token de uso único"
      : "conta autenticada verificada",
  );
  const [rejectReason, setRejectReason] = useState("");
  const [showReject, setShowReject] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleExport() {
    setFeedback(null);
    startTransition(async () => {
      const res = await generatePrivacyExportAction({
        requestId: item.id,
        verificationMethod,
      });
      if (res.ok) {
        triggerSingleJsonDownload(res.value.filename, res.value.payload);
        setFeedback({
          tone: "brand",
          message:
            "Exportação gerada e baixada com sucesso. A solicitação foi concluída.",
        });
        router.refresh();
      } else {
        setFeedback({ tone: "danger", message: res.error.message });
      }
    });
  }

  function handleErasure() {
    setFeedback(null);
    startTransition(async () => {
      const res = await executePrivacyErasureAction({
        requestId: item.id,
        verificationMethod,
      });
      if (res.ok) {
        setFeedback({
          tone: "brand",
          message:
            "Exclusão/anonimização concluída com sucesso. Dados financeiros dos pedidos foram preservados sem PII.",
        });
        router.refresh();
      } else {
        setFeedback({ tone: "danger", message: res.error.message });
      }
    });
  }

  function handleReject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await rejectPrivacyRequestAction({
        requestId: item.id,
        reason: rejectReason,
      });
      if (res.ok) {
        setFeedback({
          tone: "brand",
          message: "Solicitação rejeitada e registrada em auditoria.",
        });
        setShowReject(false);
        router.refresh();
      } else {
        setFeedback({ tone: "danger", message: res.error.message });
      }
    });
  }

  return (
    <li className="space-y-4 rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={item.type === "erasure" ? "danger" : "brand"}>
              {TYPE_LABELS[item.type]}
            </Badge>
            <Badge
              tone={
                item.status === "done"
                  ? "brand"
                  : item.status === "rejected"
                    ? "danger"
                    : "neutral"
              }
            >
              {STATUS_LABELS[item.status]}
            </Badge>
            <Badge tone="neutral">
              {item.customerId ? "Com conta" : "Sem conta"}
            </Badge>
          </div>
          <p className="break-all text-sm font-medium text-ink">
            {item.contactEmail}
          </p>
          <p className="text-xs text-ink-muted">
            ID: <span className="font-mono">{item.id}</span> · Solicitada em{" "}
            {formatDateTimeBr(new Date(item.requestedAt))}
            {item.verifiedAt
              ? ` · Verificada em ${formatDateTimeBr(new Date(item.verifiedAt))}`
              : ""}
          </p>
          {item.notes && (
            <p className="text-xs text-ink-muted">Registro: {item.notes}</p>
          )}
        </div>
      </div>

      {feedback && (
        <div role="status" aria-live="polite">
          <Toast tone={feedback.tone} message={feedback.message} />
        </div>
      )}

      {item.status === "open" && (
        <div className="space-y-3 border-t border-brand-100 pt-3">
          <FormField
            id={`verify-note-${item.id}`}
            label="Verificação de identidade (não inclua dados pessoais)"
          >
            <Input
              id={`verify-note-${item.id}`}
              value={verificationMethod}
              onChange={(e) => setVerificationMethod(e.target.value)}
              placeholder="Ex.: e-mail confirmado por token de uso único"
              className="min-h-11"
            />
          </FormField>

          <div className="flex flex-wrap gap-2">
            {item.type === "export" ? (
              <Button
                type="button"
                onClick={handleExport}
                disabled={isPending}
                className="min-h-11"
              >
                {isPending ? "Gerando..." : "Gerar exportação"}
              </Button>
            ) : (
              <Button
                type="button"
                variant="danger"
                onClick={handleErasure}
                disabled={isPending}
                className="min-h-11"
              >
                {isPending ? "Processando..." : "Excluir/anonimizar"}
              </Button>
            )}

            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowReject((v) => !v)}
              disabled={isPending}
              className="min-h-11"
            >
              {showReject ? "Cancelar recusa" : "Rejeitar"}
            </Button>
          </div>

          {showReject && (
            <form
              onSubmit={handleReject}
              className="space-y-3 rounded-lg border border-brand-200 bg-brand-50/40 p-3"
            >
              <FormField
                id={`reject-reason-${item.id}`}
                label="Motivo da recusa (sem PII)"
              >
                <Input
                  id={`reject-reason-${item.id}`}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Ex.: solicitação duplicada ou identidade não confirmada"
                  className="min-h-11"
                />
              </FormField>
              <Button
                type="submit"
                variant="danger"
                disabled={isPending}
                className="min-h-11"
              >
                Confirmar rejeição
              </Button>
            </form>
          )}
        </div>
      )}
    </li>
  );
}

export function AdminPrivacyQueueClient({
  items,
}: {
  items: AdminPrivacyRequestDto[];
}) {
  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-brand-200 bg-white p-6 text-center text-sm text-ink-muted">
        Nenhuma solicitação nesta fila.
      </div>
    );
  }

  return (
    <ul className="space-y-4" aria-label="Solicitações LGPD">
      {items.map((item) => (
        <PrivacyRequestCard key={item.id} item={item} />
      ))}
    </ul>
  );
}
