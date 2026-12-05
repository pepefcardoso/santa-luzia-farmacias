"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isOk } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import type { PayPageOrderDto } from "@/modules/orders/dto";
import {
  computeEffectivePixExpiresAt,
  computeRemainingSeconds,
  formatCountdown,
  type PaymentStatus,
} from "@/modules/payments/dto";
import { pollPixPaymentStatusAction, startPixPaymentAction } from "../actions";

const POLL_INTERVAL_MS = 3_000;
const REDIRECT_AFTER_PAID_MS = 1_500;

export interface InitialPixPayment {
  paymentId: string;
  status: PaymentStatus;
  amountCents: number;
  pixEmv: string | null;
  qrDataUrl: string | null;
  pixExpiresAt: string | null;
  paidAt: string | null;
}

export function PayOrderClient({
  order,
  initialPayment,
  serverNowIso,
}: {
  order: PayPageOrderDto;
  initialPayment: InitialPixPayment | null;
  serverNowIso: string;
}) {
  const router = useRouter();
  const [payment, setPayment] = useState<InitialPixPayment | null>(
    initialPayment,
  );
  const [starting, setStarting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.parse(serverNowIso));
  const [linkExpiredClient, setLinkExpiredClient] = useState(false);

  const attemptKeyRef = useRef<string | null>(null);
  const orderExpiresAtMs = Date.parse(order.expiresAt);
  const isLinkValid = !linkExpiredClient && nowMs < orderExpiresAtMs;

  const effectivePixExpiresAt =
    payment?.pixExpiresAt && payment.status === "PENDING"
      ? computeEffectivePixExpiresAt(
          new Date(payment.pixExpiresAt),
          new Date(order.expiresAt),
        )
      : null;

  const remainingSeconds = effectivePixExpiresAt
    ? computeRemainingSeconds(effectivePixExpiresAt, new Date(nowMs))
    : 0;

  // 1-second local countdown tick while Pix is PENDING or link is active
  useEffect(() => {
    if (payment?.status === "PAID") return;

    const id = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= orderExpiresAtMs) {
        setLinkExpiredClient(true);
      }
    }, 1_000);

    return () => {
      window.clearInterval(id);
    };
  }, [payment?.status, orderExpiresAtMs]);

  const pollOnce = useCallback(
    async (paymentId: string) => {
      const res = await pollPixPaymentStatusAction({
        publicId: order.publicId,
        paymentId,
      });
      if (!isOk(res)) {
        return;
      }
      const next = res.value;
      setPayment((prev) => {
        if (!prev || prev.paymentId !== next.paymentId) return prev;
        return {
          ...prev,
          status: next.status,
          amountCents: next.amountCents,
          pixExpiresAt: next.pixExpiresAt,
          paidAt: next.paidAt,
          ...(next.status !== "PENDING"
            ? { pixEmv: null, qrDataUrl: null }
            : {}),
        };
      });
    },
    [order.publicId],
  );

  // Poll authoritative status every 3s ONLY while tab is visible and Pix is PENDING (F3b-02)
  useEffect(() => {
    if (!payment || payment.status !== "PENDING") return;

    const paymentId = payment.paymentId;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void pollOnce(paymentId);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(id);
    };
  }, [payment, pollOnce]);

  // Redirect to /pedido/[publicId] shortly after confirmed PAID
  useEffect(() => {
    if (payment?.status !== "PAID") return;

    const id = window.setTimeout(() => {
      router.push(`/pedido/${order.publicId}`);
    }, REDIRECT_AFTER_PAID_MS);

    return () => {
      window.clearTimeout(id);
    };
  }, [payment?.status, order.publicId, router]);

  async function handleStartPix() {
    if (starting || !isLinkValid) return;
    setErrorMessage(null);
    setCopyFeedback(null);
    setStarting(true);

    if (!attemptKeyRef.current) {
      attemptKeyRef.current = `order:${order.orderId}:pix:${window.crypto.randomUUID()}`;
    }

    const res = await startPixPaymentAction({
      publicId: order.publicId,
      idempotencyKey: attemptKeyRef.current,
    });

    if (isOk(res)) {
      attemptKeyRef.current = null;
      setPayment({
        paymentId: res.value.paymentId,
        status: res.value.status,
        amountCents: res.value.amountCents,
        pixEmv: res.value.pixEmv,
        qrDataUrl: res.value.qrDataUrl,
        pixExpiresAt: res.value.pixExpiresAt,
        paidAt: res.value.paidAt,
      });
      setNowMs(Date.now());
      setStarting(false);
      return;
    }

    setErrorMessage(res.error.message);
    setStarting(false);
  }

  async function handleCopyEmv() {
    if (!payment?.pixEmv) return;
    try {
      await navigator.clipboard.writeText(payment.pixEmv);
      setCopyFeedback("Código Pix copiado!");
    } catch {
      setCopyFeedback(
        "Não foi possível copiar automaticamente. Selecione o código acima e copie manualmente.",
      );
    }
  }

  const isPixCountdownExpired =
    payment?.status === "PENDING" && remainingSeconds === 0;
  const isExpiredState =
    payment?.status === "EXPIRED" ||
    payment?.status === "FAILED" ||
    payment?.status === "CANCELLED" ||
    isPixCountdownExpired;

  const statusAnnouncement =
    payment?.status === "PAID"
      ? "Pagamento confirmado! Redirecionando para o acompanhamento do pedido."
      : !isLinkValid
        ? "O prazo deste link de pagamento expirou."
        : isExpiredState
          ? "Este código Pix expirou. Você pode gerar um novo código Pix enquanto o link do pedido estiver válido."
          : payment?.status === "PENDING"
            ? "Código Pix gerado. Escaneie o QR Code ou copie o código para pagar."
            : "Pronto para iniciar o pagamento via Pix.";

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      {/* Live region for screen readers announcing payment state transitions (AC-10) */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {statusAnnouncement}
      </div>

      {/* Order summary */}
      <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
              Pagamento online (Pix)
            </p>
            <h1 className="font-display text-2xl font-bold text-ink">
              Pedido {order.number}
            </h1>
          </div>
          <Badge
            tone={
              payment?.status === "PAID"
                ? "brand"
                : !isLinkValid || isExpiredState
                  ? "danger"
                  : "warning"
            }
          >
            {payment?.status === "PAID"
              ? "Pago"
              : !isLinkValid
                ? "Link expirado"
                : "Aguardando pagamento"}
          </Badge>
        </div>

        <ul className="divide-y divide-brand-100 text-sm">
          {order.items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 py-2"
            >
              <span className="text-ink">
                <strong className="font-semibold">{item.quantity}×</strong>{" "}
                {item.nameSnapshot}
              </span>
              <span className="shrink-0 font-medium text-ink">
                {formatBrl(cents(item.lineTotalCents))}
              </span>
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-between border-t border-brand-200 pt-3">
          <span className="text-base font-bold text-ink">Total a pagar</span>
          <span
            data-testid="pay-order-total"
            className="font-display text-xl font-bold text-brand-800"
          >
            {formatBrl(cents(order.totalCents))}
          </span>
        </div>

        <p className="text-xs text-ink-muted">
          Validade do link:{" "}
          <strong className="text-ink">
            {formatDateTimeBr(new Date(order.expiresAt))}
          </strong>{" "}
          · Unidade {order.unit.name}
        </p>
      </section>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-accent-700/30 bg-accent-50 p-4 text-sm font-medium text-accent-900"
        >
          {errorMessage}
        </div>
      )}

      {/* State 1: PAID (Success) */}
      {payment?.status === "PAID" && (
        <section
          aria-live="polite"
          className="space-y-4 rounded-xl border-2 border-brand-700 bg-brand-50 p-6 text-center shadow-sm"
        >
          <h2 className="font-display text-xl font-bold text-brand-800">
            Pagamento confirmado!
          </h2>
          <p className="text-sm text-ink">
            Recebemos o pagamento de{" "}
            <strong>{formatBrl(cents(payment.amountCents))}</strong> do pedido{" "}
            <strong>{order.number}</strong>. Você será redirecionado para
            acompanhar o preparo na unidade.
          </p>
          <div className="pt-1">
            <Link
              href={`/pedido/${order.publicId}`}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-brand-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
            >
              Acompanhar pedido
            </Link>
          </div>
        </section>
      )}

      {/* State 2: Link expired while open */}
      {payment?.status !== "PAID" && !isLinkValid && (
        <section
          aria-live="polite"
          className="space-y-3 rounded-xl border border-accent-700/30 bg-accent-50 p-5 text-sm text-accent-900 shadow-sm"
        >
          <h2 className="font-display text-lg font-bold">
            Prazo do link de pagamento encerrado
          </h2>
          <p>
            O prazo da reserva para este pedido terminou. Entre em contato com a
            unidade {order.unit.name}
            {order.unit.phone ? ` (${order.unit.phone})` : ""} caso deseje
            refazer o pedido.
          </p>
        </section>
      )}

      {/* State 3: Initial (no Pix yet) */}
      {payment === null && isLinkValid && (
        <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
          <h2 className="font-display text-lg font-bold text-ink">
            Pagar com Pix
          </h2>
          <p className="text-sm text-ink-muted">
            Clique no botão abaixo para gerar o QR Code e o código copia e cola
            do Pix no valor exato de{" "}
            <strong className="text-ink">
              {formatBrl(cents(order.totalCents))}
            </strong>
            .
          </p>
          <Button
            type="button"
            className="w-full min-h-[44px] sm:w-auto"
            disabled={starting}
            onClick={handleStartPix}
          >
            {starting ? "Gerando Pix..." : "Gerar Pix"}
          </Button>
        </section>
      )}

      {/* State 4: Active PENDING Pix with QR + Copy-and-Paste + Countdown */}
      {payment?.status === "PENDING" && !isPixCountdownExpired && isLinkValid && (
        <section className="space-y-5 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">
              Escaneie o QR Code Pix
            </h2>
            <p
              data-testid="pix-countdown"
              className="rounded-lg bg-brand-50 px-3 py-1.5 text-sm font-bold text-brand-800"
            >
              Expira em {formatCountdown(remainingSeconds)}
            </p>
          </div>

          {payment.qrDataUrl && (
            <div className="flex justify-center">
              <div className="rounded-xl border border-brand-200 bg-white p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={payment.qrDataUrl}
                  alt="QR Code Pix para pagamento do pedido"
                  width={224}
                  height={224}
                  data-testid="pix-qr-image"
                  className="h-56 w-56"
                />
              </div>
            </div>
          )}

          {payment.pixEmv && (
            <div className="space-y-2">
              <label
                htmlFor="pix-copia-cola"
                className="block text-sm font-semibold text-ink"
              >
                Pix copia e cola
              </label>
              <textarea
                id="pix-copia-cola"
                readOnly
                rows={3}
                value={payment.pixEmv}
                aria-label="Código Pix copia e cola"
                className="w-full rounded-lg border border-brand-200 bg-surface p-3 font-mono text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full min-h-[44px] sm:w-auto"
                  onClick={handleCopyEmv}
                >
                  Copiar código Pix
                </Button>
                {copyFeedback && (
                  <span
                    role="status"
                    aria-live="polite"
                    className="text-xs font-semibold text-brand-700"
                  >
                    {copyFeedback}
                  </span>
                )}
              </div>
            </div>
          )}

          <p className="text-xs text-ink-muted">
            Valor da cobrança:{" "}
            <strong className="text-ink">
              {formatBrl(cents(payment.amountCents))}
            </strong>
            . Esta página verifica automaticamente a confirmação do pagamento.
          </p>
        </section>
      )}

      {/* State 5: Pix EXPIRED / FAILED while link is still valid */}
      {payment !== null &&
        payment.status !== "PAID" &&
        isExpiredState &&
        isLinkValid && (
          <section
            aria-live="polite"
            className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
          >
            <h2 className="font-display text-lg font-bold text-ink">
              Código Pix expirado
            </h2>
            <p className="text-sm text-ink-muted">
              O tempo deste código Pix terminou, mas o link do seu pedido ainda
              está válido. Gere um novo código Pix para concluir o pagamento.
            </p>
            <Button
              type="button"
              className="w-full min-h-[44px] sm:w-auto"
              disabled={starting}
              onClick={handleStartPix}
            >
              {starting ? "Gerando novo Pix..." : "Gerar novo Pix"}
            </Button>
          </section>
        )}
    </div>
  );
}
