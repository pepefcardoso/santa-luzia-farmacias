"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  Badge,
  Button,
  Dialog,
  FormField,
  Input,
  Textarea,
  Toast,
  type BadgeTone,
} from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import {
  PAYMENT_METHOD_LABELS_PT,
  PAYMENT_PROVIDER_LABELS_PT,
  PAYMENT_STATUS_LABELS_PT,
  REFUND_STATUS_LABELS_PT,
  type OrderPaymentsPanelDto,
  type PaymentStatus,
  type RefundStatus,
} from "@/modules/payments/dto";
import {
  requestRefundAction,
  retryRefundAction,
} from "../../pagamentos/actions";

function paymentTone(status: PaymentStatus): BadgeTone {
  if (status === "PAID") return "brand";
  if (status === "REFUNDED" || status === "PARTIALLY_REFUNDED") return "warning";
  if (status === "FAILED") return "danger";
  return "neutral";
}

function refundTone(status: RefundStatus): BadgeTone {
  if (status === "done") return "brand";
  if (status === "failed") return "danger";
  return "warning";
}

function formatCentsForInput(value: number): string {
  const reais = Math.floor(value / 100);
  const rem = Math.abs(value % 100);
  return `${reais},${String(rem).padStart(2, "0")}`;
}

function parseBrlInputToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/[^\d.,]/g, "");
  if (!cleaned) return null;
  let normalized = cleaned;
  if (cleaned.includes(",")) {
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  const reais = Number(match[1]);
  const centPart = (match[2] ?? "").padEnd(2, "0");
  const total = reais * 100 + Number(centPart);
  return Number.isSafeInteger(total) ? total : null;
}

export function OrderPaymentsPanel({
  orderId,
  orderNumber,
  unitId,
  panel,
}: {
  orderId: string;
  orderNumber: string;
  unitId: string;
  panel: OrderPaymentsPanelDto;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [refundModalOpen, setRefundModalOpen] = useState(false);
  const [amountInput, setAmountInput] = useState(() =>
    formatCentsForInput(panel.refundableBalanceCents),
  );
  const [reasonInput, setReasonInput] = useState("");
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);

  const openRefundModal = () => {
    setFeedback(null);
    setAmountInput(formatCentsForInput(panel.refundableBalanceCents));
    setReasonInput("");
    setRefundModalOpen(true);
  };

  const handleSubmitRefund = () => {
    setFeedback(null);
    const parsedCents = parseBrlInputToCents(amountInput);
    if (parsedCents === null || parsedCents <= 0) {
      setFeedback({
        tone: "danger",
        message: "Informe um valor de reembolso válido maior que zero.",
      });
      return;
    }
    if (parsedCents > panel.refundableBalanceCents) {
      setFeedback({
        tone: "danger",
        message: `O valor não pode exceder o saldo reembolsável (${formatBrl(cents(panel.refundableBalanceCents))}).`,
      });
      return;
    }
    const cleanReason = reasonInput.trim();
    if (cleanReason.length < 3) {
      setFeedback({
        tone: "danger",
        message: "Informe o motivo do reembolso (mínimo 3 caracteres).",
      });
      return;
    }

    startTransition(async () => {
      const res = await requestRefundAction({
        orderId,
        orderNumber,
        unitId,
        amountCents: parsedCents,
        reason: cleanReason,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setRefundModalOpen(false);
      setReasonInput("");
      setFeedback({
        tone: "brand",
        message: `Reembolso de ${formatBrl(cents(res.value.amountCents))} solicitado e enfileirado para processamento.`,
      });
      router.refresh();
    });
  };

  const handleRetryRefund = (refundId: string) => {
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
        message: "Nova tentativa de reembolso enfileirada.",
      });
      router.refresh();
    });
  };

  return (
    <section
      aria-labelledby="order-payments-heading"
      className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id="order-payments-heading"
            className="font-display text-lg font-bold text-ink"
          >
            Pagamento e reembolsos
          </h2>
          <p className="text-xs text-ink-muted">
            Tentativas de cobrança online, saldo reembolsável e estornos
            registrados.
          </p>
        </div>
        {panel.canRequestRefund && (
          <Button
            type="button"
            variant="secondary"
            className="min-h-[44px]"
            disabled={isPending}
            onClick={openRefundModal}
          >
            Reembolsar
          </Button>
        )}
      </div>

      {feedback && (
        <Toast tone={feedback.tone} message={feedback.message} />
      )}

      {/* Financial summary */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-brand-100 bg-surface p-3">
          <p className="text-xs text-ink-muted">Pago online</p>
          <p className="mt-1 font-display text-base font-bold text-ink">
            {formatBrl(cents(panel.paidTotalCents))}
          </p>
        </div>
        <div className="rounded-lg border border-brand-100 bg-surface p-3">
          <p className="text-xs text-ink-muted">Reembolsado</p>
          <p className="mt-1 font-display text-base font-bold text-ink">
            {formatBrl(cents(panel.refundedDoneCents))}
          </p>
        </div>
        <div className="rounded-lg border border-brand-100 bg-surface p-3">
          <p className="text-xs text-ink-muted">Em processamento</p>
          <p className="mt-1 font-display text-base font-bold text-ink">
            {formatBrl(cents(panel.refundPendingCents))}
          </p>
        </div>
        <div className="rounded-lg border border-brand-100 bg-surface p-3">
          <p className="text-xs text-ink-muted">Saldo reembolsável</p>
          <p className="mt-1 font-display text-base font-bold text-brand-800">
            {formatBrl(cents(panel.refundableBalanceCents))}
          </p>
        </div>
      </div>

      {/* Payment attempts */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-ink">
          Tentativas de pagamento ({panel.payments.length})
        </h3>
        {panel.payments.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhuma cobrança online iniciada para este pedido.
          </p>
        ) : (
          <ul className="divide-y divide-brand-100 rounded-lg border border-brand-100">
            {panel.payments.map((p) => (
              <li
                key={p.id}
                className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink">
                      {PAYMENT_METHOD_LABELS_PT[p.method]} ·{" "}
                      {PAYMENT_PROVIDER_LABELS_PT[p.provider]}
                    </span>
                    <Badge tone={paymentTone(p.status)}>
                      {PAYMENT_STATUS_LABELS_PT[p.status]}
                    </Badge>
                    {p.needsReview && (
                      <Badge tone="danger">Revisão necessária</Badge>
                    )}
                  </div>
                  <p className="text-xs text-ink-muted">
                    Criado em {formatDateTimeBr(new Date(p.createdAt))}
                    {p.paidAt
                      ? ` · Pago em ${formatDateTimeBr(new Date(p.paidAt))}`
                      : ""}
                    {p.pixExpiresAt && p.status === "PENDING"
                      ? ` · Expira em ${formatDateTimeBr(new Date(p.pixExpiresAt))}`
                      : ""}
                  </p>
                  {p.reviewReason && (
                    <p className="text-xs text-red-700">
                      Motivo da revisão: {p.reviewReason}
                    </p>
                  )}
                </div>
                <div className="text-right font-semibold text-ink">
                  {formatBrl(cents(p.amountCents))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Refunds */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-ink">
          Reembolsos ({panel.refunds.length})
        </h3>
        {panel.refunds.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhum reembolso registrado para este pedido.
          </p>
        ) : (
          <ul className="divide-y divide-brand-100 rounded-lg border border-brand-100">
            {panel.refunds.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink">
                      {formatBrl(cents(r.amountCents))}
                    </span>
                    <Badge tone={refundTone(r.status)}>
                      {REFUND_STATUS_LABELS_PT[r.status]}
                    </Badge>
                    <span className="text-xs text-ink-muted">
                      Tentativas: {r.attempts}
                    </span>
                  </div>
                  <p className="text-xs text-ink-muted">
                    Motivo: {r.reason} · Criado em{" "}
                    {formatDateTimeBr(new Date(r.createdAt))}
                  </p>
                  {r.failureCode && (
                    <p className="text-xs font-mono text-red-700">
                      Código da falha: {r.failureCode}
                    </p>
                  )}
                </div>
                {r.canRetry && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="min-h-[44px]"
                    disabled={isPending}
                    onClick={() => handleRetryRefund(r.id)}
                  >
                    Tentar novamente
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Dialog
        open={refundModalOpen}
        onClose={() => setRefundModalOpen(false)}
        title={`Solicitar reembolso — ${orderNumber}`}
      >
        <div className="space-y-4">
          <p className="text-xs text-ink-muted">
            Saldo reembolsável disponível:{" "}
            {formatBrl(cents(panel.refundableBalanceCents))}.
          </p>
          <FormField
            id="refund-amount-input"
            label="Valor do reembolso (R$)"
            hint={`Máximo: ${formatBrl(cents(panel.refundableBalanceCents))}`}
          >
            <Input
              id="refund-amount-input"
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder="0,00"
              className="min-h-[44px]"
            />
          </FormField>

          <FormField
            id="refund-reason-input"
            label="Motivo do reembolso"
            hint="Descreva o motivo operacional (sem dados pessoais)."
          >
            <Textarea
              id="refund-reason-input"
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
              rows={3}
              maxLength={200}
              placeholder="Ex.: Desistência do cliente ou item indisponível"
            />
          </FormField>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => setRefundModalOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleSubmitRefund}
            >
              {isPending ? "Solicitando…" : "Confirmar reembolso"}
            </Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
