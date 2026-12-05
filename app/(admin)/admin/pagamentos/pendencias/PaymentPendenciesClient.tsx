"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Badge, Button, Toast } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import {
  PAYMENT_PROVIDER_LABELS_PT,
  PAYMENT_STATUS_LABELS_PT,
  REFUND_STATUS_LABELS_PT,
  type PaymentPendenciesDto,
} from "@/modules/payments/dto";
import { retryRefundAction } from "../actions";

function buildReconciliationTableText(data: PaymentPendenciesDto): string {
  const lines: string[] = [
    "Tipo\tPedido\tUnidade\tProvedor\tValor\tStatus\tDetalhe\tAtualizadoEm",
  ];

  for (const r of data.failedRefunds) {
    lines.push(
      [
        "REEMBOLSO_FALHO",
        r.orderNumber,
        r.unitName,
        r.provider,
        formatBrl(cents(r.amountCents)),
        r.status,
        r.failureCode ?? r.reason,
        formatDateTimeBr(new Date(r.updatedAt)),
      ].join("\t"),
    );
  }

  for (const r of data.stuckRequestedRefunds) {
    lines.push(
      [
        "REEMBOLSO_ATRASADO_15M",
        r.orderNumber,
        r.unitName,
        r.provider,
        formatBrl(cents(r.amountCents)),
        r.status,
        r.reason,
        formatDateTimeBr(new Date(r.createdAt)),
      ].join("\t"),
    );
  }

  for (const p of data.needsReviewPayments) {
    lines.push(
      [
        "PAGAMENTO_REVISAO",
        p.orderNumber,
        p.unitName,
        p.provider,
        formatBrl(cents(p.amountCents)),
        p.status,
        p.reviewReason ?? "needs_review",
        formatDateTimeBr(new Date(p.updatedAt)),
      ].join("\t"),
    );
  }

  return lines.join("\n");
}

export function PaymentPendenciesClient({
  pendencies,
}: {
  pendencies: PaymentPendenciesDto;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);

  const totalCount =
    pendencies.failedRefunds.length +
    pendencies.stuckRequestedRefunds.length +
    pendencies.needsReviewPayments.length;

  const handleRetry = (
    refundId: string,
    unitId: string,
    orderNumber: string,
  ) => {
    setFeedback(null);
    startTransition(async () => {
      const res = await retryRefundAction({
        refundId,
        unitId,
        orderNumber,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setFeedback({
        tone: "brand",
        message: `Nova tentativa de reembolso enfileirada para o pedido ${orderNumber}.`,
      });
      router.refresh();
    });
  };

  const handleCopyTable = async () => {
    try {
      const text = buildReconciliationTableText(pendencies);
      await navigator.clipboard.writeText(text);
      setFeedback({
        tone: "brand",
        message:
          "Tabela de pendências copiada para a área de transferência (sem dados pessoais).",
      });
    } catch {
      setFeedback({
        tone: "danger",
        message:
          "Não foi possível copiar automaticamente. Use o botão Imprimir para conciliação manual.",
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Pendências de pagamento e reembolso
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Reembolsos com falha, reembolsos solicitados há mais de 15 minutos e
            pagamentos sinalizados para revisão. Sem dados pessoais de contato.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 print:hidden">
          <Button
            type="button"
            variant="secondary"
            className="min-h-[44px]"
            disabled={totalCount === 0}
            onClick={handleCopyTable}
          >
            Copiar pendências
          </Button>
          <Button
            type="button"
            variant="secondary"
            className="min-h-[44px]"
            onClick={() => window.print()}
          >
            Imprimir conciliação
          </Button>
        </div>
      </div>

      {feedback && (
        <Toast tone={feedback.tone} message={feedback.message} />
      )}

      {/* KPI cards */}
      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase text-ink-muted">
            Reembolsos falhos
          </p>
          <p className="mt-1 font-display text-2xl font-bold text-red-700">
            {pendencies.failedRefunds.length}
          </p>
        </div>
        <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase text-ink-muted">
            Reembolsos &gt; 15 min
          </p>
          <p className="mt-1 font-display text-2xl font-bold text-ink">
            {pendencies.stuckRequestedRefunds.length}
          </p>
        </div>
        <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase text-ink-muted">
            Pagamentos em revisão
          </p>
          <p className="mt-1 font-display text-2xl font-bold text-ink">
            {pendencies.needsReviewPayments.length}
          </p>
        </div>
      </section>

      {/* 1. Failed refunds */}
      <section
        aria-labelledby="failed-refunds-heading"
        className="space-y-3 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <h2
          id="failed-refunds-heading"
          className="font-display text-base font-bold text-ink"
        >
          Reembolsos com falha ({pendencies.failedRefunds.length})
        </h2>
        {pendencies.failedRefunds.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhum reembolso com falha no momento.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-brand-200 text-xs uppercase text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Pedido</th>
                  <th className="py-2 pr-3">Unidade</th>
                  <th className="py-2 pr-3">Provedor</th>
                  <th className="py-2 pr-3">Valor</th>
                  <th className="py-2 pr-3">Falha / Motivo</th>
                  <th className="py-2 pr-3">Atualizado</th>
                  <th className="py-2 print:hidden">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-100">
                {pendencies.failedRefunds.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 pr-3 font-semibold">
                      <Link
                        href={`/admin/pedidos/${encodeURIComponent(r.orderNumber)}`}
                        className="inline-flex min-h-[44px] items-center text-brand-700 hover:underline"
                      >
                        {r.orderNumber}
                      </Link>
                    </td>
                    <td className="py-3 pr-3 text-ink">{r.unitName}</td>
                    <td className="py-3 pr-3 text-ink">
                      {PAYMENT_PROVIDER_LABELS_PT[r.provider]}
                    </td>
                    <td className="py-3 pr-3 font-semibold text-ink">
                      {formatBrl(cents(r.amountCents))}
                    </td>
                    <td className="py-3 pr-3">
                      <div className="space-y-1">
                        <Badge tone="danger">
                          {r.failureCode ?? REFUND_STATUS_LABELS_PT[r.status]}
                        </Badge>
                        <p className="text-xs text-ink-muted">{r.reason}</p>
                      </div>
                    </td>
                    <td className="py-3 pr-3 text-xs text-ink-muted">
                      {formatDateTimeBr(new Date(r.updatedAt))}
                    </td>
                    <td className="py-3 print:hidden">
                      {r.canRetry && (
                        <Button
                          type="button"
                          variant="secondary"
                          className="min-h-[44px]"
                          disabled={isPending}
                          onClick={() =>
                            handleRetry(r.id, r.unitId, r.orderNumber)
                          }
                        >
                          Tentar novamente
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Stuck requested refunds (> 15 min) */}
      <section
        aria-labelledby="stuck-refunds-heading"
        className="space-y-3 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <h2
          id="stuck-refunds-heading"
          className="font-display text-base font-bold text-ink"
        >
          Reembolsos solicitados há mais de 15 min (
          {pendencies.stuckRequestedRefunds.length})
        </h2>
        {pendencies.stuckRequestedRefunds.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhum reembolso aguardando processamento acima de 15 minutos.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-brand-200 text-xs uppercase text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Pedido</th>
                  <th className="py-2 pr-3">Unidade</th>
                  <th className="py-2 pr-3">Provedor</th>
                  <th className="py-2 pr-3">Valor</th>
                  <th className="py-2 pr-3">Motivo</th>
                  <th className="py-2">Solicitado em</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-100">
                {pendencies.stuckRequestedRefunds.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 pr-3 font-semibold">
                      <Link
                        href={`/admin/pedidos/${encodeURIComponent(r.orderNumber)}`}
                        className="inline-flex min-h-[44px] items-center text-brand-700 hover:underline"
                      >
                        {r.orderNumber}
                      </Link>
                    </td>
                    <td className="py-3 pr-3 text-ink">{r.unitName}</td>
                    <td className="py-3 pr-3 text-ink">
                      {PAYMENT_PROVIDER_LABELS_PT[r.provider]}
                    </td>
                    <td className="py-3 pr-3 font-semibold text-ink">
                      {formatBrl(cents(r.amountCents))}
                    </td>
                    <td className="py-3 pr-3 text-xs text-ink-muted">
                      {r.reason}
                    </td>
                    <td className="py-3 text-xs text-ink-muted">
                      {formatDateTimeBr(new Date(r.createdAt))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Needs review payments */}
      <section
        aria-labelledby="needs-review-heading"
        className="space-y-3 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <h2
          id="needs-review-heading"
          className="font-display text-base font-bold text-ink"
        >
          Pagamentos sinalizados para revisão (
          {pendencies.needsReviewPayments.length})
        </h2>
        {pendencies.needsReviewPayments.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhum pagamento sinalizado para revisão manual.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-brand-200 text-xs uppercase text-ink-muted">
                <tr>
                  <th className="py-2 pr-3">Pedido</th>
                  <th className="py-2 pr-3">Unidade</th>
                  <th className="py-2 pr-3">Provedor</th>
                  <th className="py-2 pr-3">Valor</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Motivo</th>
                  <th className="py-2">Atualizado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-100">
                {pendencies.needsReviewPayments.map((p) => (
                  <tr key={p.id}>
                    <td className="py-3 pr-3 font-semibold">
                      <Link
                        href={`/admin/pedidos/${encodeURIComponent(p.orderNumber)}`}
                        className="inline-flex min-h-[44px] items-center text-brand-700 hover:underline"
                      >
                        {p.orderNumber}
                      </Link>
                    </td>
                    <td className="py-3 pr-3 text-ink">{p.unitName}</td>
                    <td className="py-3 pr-3 text-ink">
                      {PAYMENT_PROVIDER_LABELS_PT[p.provider]}
                    </td>
                    <td className="py-3 pr-3 font-semibold text-ink">
                      {formatBrl(cents(p.amountCents))}
                    </td>
                    <td className="py-3 pr-3">
                      <Badge tone="warning">
                        {PAYMENT_STATUS_LABELS_PT[p.status]}
                      </Badge>
                    </td>
                    <td className="py-3 pr-3 text-xs text-ink-muted">
                      {p.reviewReason ?? "revisão manual"}
                    </td>
                    <td className="py-3 text-xs text-ink-muted">
                      {formatDateTimeBr(new Date(p.updatedAt))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
