"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isOk } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import type { PayPageOrderDto } from "@/modules/orders/dto";
import {
  CARD_DECLINED_GENERIC_MESSAGE,
  computeEffectivePixExpiresAt,
  computeRemainingSeconds,
  formatCountdown,
  type CardCaptureTokenResult,
  type CardPaymentConfigDto,
  type PaymentMethod,
  type PaymentStatus,
} from "@/modules/payments/dto";
import {
  pollPixPaymentStatusAction,
  refreshCieloSopAccessTokenAction,
  startCardPaymentAction,
  startPixPaymentAction,
} from "../actions";
import { CardCapture } from "./CardCapture";
import type { CieloSopTokenRefreshOutcome } from "./CieloCardCapture";
import {
  CIELO_SOP_ERROR_MESSAGES,
  CIELO_SOP_SCRIPT_SRC,
  computeMonotonicTokenDeadlineMs,
  formatCieloSopRefreshErrorMessage,
} from "./cielo-sop-helpers";
import { createLatestOnlyGuard, type LatestOnlyGuard } from "./latest-only";

const POLL_INTERVAL_MS = 3_000;
const REDIRECT_AFTER_PAID_MS = 1_500;

export interface InitialPaymentState {
  paymentId: string;
  method: PaymentMethod;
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
  pixAvailable = true,
  cardConfig,
  serverNowIso,
  cspNonce,
}: {
  order: PayPageOrderDto;
  initialPayment: InitialPaymentState | null;
  pixAvailable?: boolean;
  cardConfig: CardPaymentConfigDto;
  serverNowIso: string;
  cspNonce?: string;
}) {
  const router = useRouter();
  const [payment, setPayment] = useState<InitialPaymentState | null>(
    initialPayment,
  );
  const [activeTab, setActiveTab] = useState<PaymentMethod>(() => {
    if (
      initialPayment?.method === "credit_card" &&
      (initialPayment.status === "IN_REVIEW" ||
        initialPayment.status === "PAID")
    ) {
      return "credit_card";
    }
    if (!pixAvailable && cardConfig.enabled) {
      return "credit_card";
    }
    return "pix";
  });
  const [starting, setStarting] = useState(false);
  const [cardSubmitting, setCardSubmitting] = useState(false);
  const [selectedInstallments, setSelectedInstallments] = useState<number>(
    cardConfig.installments[0]?.count ?? 1,
  );
  const [cardLockedUntilIso, setCardLockedUntilIso] = useState<string | null>(
    cardConfig.lockedUntilIso,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.parse(serverNowIso));
  const [linkExpiredClient, setLinkExpiredClient] = useState(false);

  const [cieloSopState, setCieloSopState] = useState(cardConfig.cieloSop);
  const [cieloTokenConsumed, setCieloTokenConsumed] = useState(false);
  const [cieloTokenDeadlineMs, setCieloTokenDeadlineMs] = useState<
    number | null
  >(() =>
    computeMonotonicTokenDeadlineMs(
      cardConfig.cieloSop?.accessTokenTtlSeconds,
      typeof performance !== "undefined" ? performance.now() : 0,
    ),
  );
  const [refreshGuard] = useState<LatestOnlyGuard>(() =>
    createLatestOnlyGuard(),
  );

  useEffect(() => {
    return () => {
      refreshGuard.invalidate();
    };
  }, [refreshGuard]);

  const shouldLoadCieloSopScript =
    cardConfig.enabled &&
    cardConfig.provider === "cielo" &&
    Boolean(cieloSopState?.accessToken);

  const [cieloScriptStatus, setCieloScriptStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");

  const attemptKeyRef = useRef<string | null>(null);
  const orderExpiresAtMs = Date.parse(order.expiresAt);
  const isLinkValid = !linkExpiredClient && nowMs < orderExpiresAtMs;
  const isCardLocked =
    cardLockedUntilIso !== null && Date.parse(cardLockedUntilIso) > nowMs;

  const effectivePixExpiresAt =
    payment?.method === "pix" &&
    payment.pixExpiresAt &&
    payment.status === "PENDING"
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
        if (
          prev.method === "credit_card" &&
          prev.status === "IN_REVIEW" &&
          next.status === "FAILED"
        ) {
          setErrorMessage(CARD_DECLINED_GENERIC_MESSAGE);
        }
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

  // Poll authoritative status every 3s ONLY while tab is visible and payment is PENDING or IN_REVIEW (F3b-02, F3c-01)
  useEffect(() => {
    if (
      !payment ||
      (payment.status !== "PENDING" && payment.status !== "IN_REVIEW")
    ) {
      return;
    }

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
        method: "pix",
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

  const handleCieloTokenConsumed = useCallback(() => {
    setCieloTokenConsumed(true);
  }, []);

  const handleRefreshCieloToken =
    useCallback(async (): Promise<CieloSopTokenRefreshOutcome> => {
      if (!isLinkValid || isCardLocked) {
        return {
          ok: false,
          locked: isCardLocked,
          message: CIELO_SOP_ERROR_MESSAGES.tokenRefreshFailed,
        };
      }
      const gen = refreshGuard.begin();

      const res = await refreshCieloSopAccessTokenAction({
        publicId: order.publicId,
      });
      if (!refreshGuard.isCurrent(gen)) {
        return { ok: false, stale: true };
      }

      if (!isOk(res)) {
        return {
          ok: false,
          message: formatCieloSopRefreshErrorMessage(res.error),
        };
      }
      const data = res.value;
      if (data.outcome === "locked") {
        if (data.lockedUntilIso) {
          setCardLockedUntilIso(data.lockedUntilIso);
        }
        setErrorMessage(data.message ?? CARD_DECLINED_GENERIC_MESSAGE);
        return {
          ok: false,
          locked: true,
          message: data.message ?? CARD_DECLINED_GENERIC_MESSAGE,
        };
      }
      if (!data.accessToken) {
        return {
          ok: false,
          message: CIELO_SOP_ERROR_MESSAGES.tokenRefreshFailed,
        };
      }
      const nextDeadlineMs = computeMonotonicTokenDeadlineMs(
        data.accessTokenTtlSeconds,
        typeof performance !== "undefined" ? performance.now() : 0,
      );
      setCieloSopState((prev) =>
        prev
          ? {
              ...prev,
              accessToken: data.accessToken,
              accessTokenTtlSeconds: data.accessTokenTtlSeconds,
            }
          : prev,
      );
      setCieloTokenDeadlineMs(nextDeadlineMs);
      setCieloTokenConsumed(false);
      return {
        ok: true,
        accessToken: data.accessToken,
        deadlineMonotonicMs: nextDeadlineMs,
      };
    }, [isCardLocked, isLinkValid, order.publicId, refreshGuard]);

  async function handleCardTokenReady(tokenResult: CardCaptureTokenResult) {
    if (cardSubmitting || !isLinkValid || isCardLocked) return;
    setErrorMessage(null);
    setCardSubmitting(true);

    const attemptId = window.crypto.randomUUID();

    // AC-2: Server Action receives ONLY publicId, opaque token, installments, and attemptId
    const res = await startCardPaymentAction({
      publicId: order.publicId,
      token: tokenResult.token,
      installments: selectedInstallments,
      attemptId,
    });

    if (!isOk(res)) {
      setErrorMessage(res.error.message);
      setCardSubmitting(false);
      return;
    }

    const data = res.value;
    if (data.outcome === "paid" && data.paymentId) {
      setPayment({
        paymentId: data.paymentId,
        method: "credit_card",
        status: "PAID",
        amountCents: data.amountCents ?? order.totalCents,
        pixEmv: null,
        qrDataUrl: null,
        pixExpiresAt: null,
        paidAt: data.paidAt,
      });
      setCardSubmitting(false);
      return;
    }

    if (data.outcome === "in_review" && data.paymentId) {
      setPayment({
        paymentId: data.paymentId,
        method: "credit_card",
        status: "IN_REVIEW",
        amountCents: data.amountCents ?? order.totalCents,
        pixEmv: null,
        qrDataUrl: null,
        pixExpiresAt: null,
        paidAt: null,
      });
      setCardSubmitting(false);
      return;
    }

    if (data.outcome === "locked") {
      setCardLockedUntilIso(data.lockedUntilIso);
      setErrorMessage(
        data.message ?? CARD_DECLINED_GENERIC_MESSAGE,
      );
      setCardSubmitting(false);
      return;
    }

    // Declined / FAILED
    if (data.lockedUntilIso) {
      setCardLockedUntilIso(data.lockedUntilIso);
    }
    setErrorMessage(data.message ?? CARD_DECLINED_GENERIC_MESSAGE);
    setCardSubmitting(false);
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
    payment?.method === "pix" &&
    payment.status === "PENDING" &&
    remainingSeconds === 0;
  const isPixExpiredState =
    payment?.method === "pix" &&
    (payment.status === "EXPIRED" ||
      payment.status === "FAILED" ||
      payment.status === "CANCELLED" ||
      isPixCountdownExpired);
  const isCardInReview =
    payment?.method === "credit_card" && payment.status === "IN_REVIEW";
  const showMethodTabs =
    pixAvailable &&
    cardConfig.enabled &&
    payment?.status !== "PAID" &&
    !isCardInReview &&
    isLinkValid;

  const statusAnnouncement =
    payment?.status === "PAID"
      ? "Pagamento confirmado! Redirecionando para o acompanhamento do pedido."
      : !isLinkValid
        ? "O prazo deste link de pagamento expirou."
        : isCardInReview
          ? "Pagamento com cartão em análise. Aguarde a confirmação automática."
          : cardSubmitting
            ? "Processando pagamento com cartão de crédito."
            : isCardLocked && activeTab === "credit_card"
              ? "Tentativas de cartão temporariamente bloqueadas para este pedido."
              : isPixExpiredState
                ? "Este código Pix expirou. Você pode gerar um novo código Pix enquanto o link do pedido estiver válido."
                : payment?.method === "pix" && payment.status === "PENDING"
                  ? "Código Pix gerado. Escaneie o QR Code ou copie o código para pagar."
                  : activeTab === "credit_card"
                    ? "Pronto para pagar com cartão de crédito."
                    : "Pronto para iniciar o pagamento via Pix.";

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      {/* Self-hosted Cielo SOP script loaded ONLY on /pagar when Cielo card is active (F3c-04, REV-4) */}
      {shouldLoadCieloSopScript && (
        <Script
          src={CIELO_SOP_SCRIPT_SRC}
          nonce={cspNonce}
          strategy="afterInteractive"
          onReady={() => setCieloScriptStatus("ready")}
          onError={() => setCieloScriptStatus("error")}
        />
      )}

      {/* Live region for screen readers announcing payment state transitions (AC-10) */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {statusAnnouncement}
      </div>

      {/* Order summary */}
      <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
              {cardConfig.enabled
                ? "Pagamento online (Pix ou Cartão)"
                : "Pagamento online (Pix)"}
            </p>
            <h1 className="font-display text-2xl font-bold text-ink">
              Pedido {order.number}
            </h1>
          </div>
          <Badge
            tone={
              payment?.status === "PAID"
                ? "brand"
                : !isLinkValid || isPixExpiredState
                  ? "danger"
                  : "warning"
            }
          >
            {payment?.status === "PAID"
              ? "Pago"
              : !isLinkValid
                ? "Link expirado"
                : isCardInReview
                  ? "Em análise"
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

      {/* Method tabs (Pix | Cartão de crédito) when both are enabled */}
      {showMethodTabs && (
        <div
          role="tablist"
          aria-label="Forma de pagamento"
          className="grid grid-cols-2 gap-2 rounded-xl border border-brand-200 bg-white p-1.5 shadow-sm"
        >
          <button
            type="button"
            role="tab"
            id="tab-pix"
            aria-selected={activeTab === "pix"}
            aria-controls={activeTab === "pix" ? "panel-pix" : undefined}
            onClick={() => {
              setActiveTab("pix");
              setErrorMessage(null);
            }}
            className={`min-h-[44px] rounded-lg px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-800 ${
              activeTab === "pix"
                ? "bg-brand-800 text-white"
                : "text-ink hover:bg-brand-50"
            }`}
          >
            Pix
          </button>
          <button
            type="button"
            role="tab"
            id="tab-card"
            aria-selected={activeTab === "credit_card"}
            aria-controls={activeTab === "credit_card" ? "panel-card" : undefined}
            onClick={() => {
              setActiveTab("credit_card");
              setErrorMessage(null);
            }}
            className={`min-h-[44px] rounded-lg px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-800 ${
              activeTab === "credit_card"
                ? "bg-brand-800 text-white"
                : "text-ink hover:bg-brand-50"
            }`}
          >
            Cartão de crédito
          </button>
        </div>
      )}

      {/* Card IN_REVIEW state (takes priority when card is under antifraud review) */}
      {isCardInReview && isLinkValid && (
        <section
          aria-live="polite"
          data-testid="card-in-review"
          className="space-y-3 rounded-xl border-2 border-brand-300 bg-brand-50 p-5 shadow-sm"
        >
          <h2 className="font-display text-lg font-bold text-brand-900">
            Pagamento em análise
          </h2>
          <p className="text-sm text-ink">
            Recebemos os dados do pagamento de{" "}
            <strong>{formatBrl(cents(payment.amountCents))}</strong> e a
            operadora está realizando uma verificação de segurança.
          </p>
          <p className="text-xs text-ink-muted">
            Esta página atualiza automaticamente assim que a análise for
            concluída. Você também receberá a confirmação por e-mail.
          </p>
        </section>
      )}

      {/* Credit Card Tab Panel */}
      {activeTab === "credit_card" &&
        cardConfig.enabled &&
        cardConfig.provider &&
        payment?.status !== "PAID" &&
        !isCardInReview &&
        isLinkValid && (
          <section
            id="panel-card"
            role={showMethodTabs ? "tabpanel" : undefined}
            aria-labelledby={showMethodTabs ? "tab-card" : undefined}
            className="space-y-5 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
          >
            <div>
              <h2 className="font-display text-lg font-bold text-ink">
                Pagar com cartão de crédito
              </h2>
              <p className="mt-1 text-sm text-ink-muted">
                Escolha o parcelamento sem juros para o valor exato de{" "}
                <strong className="text-ink">
                  {formatBrl(cents(order.totalCents))}
                </strong>
                .
              </p>
            </div>

            {isCardLocked ? (
              <div
                role="alert"
                data-testid="card-lockout-banner"
                className="space-y-2 rounded-lg border border-accent-700/30 bg-accent-50 p-4 text-sm text-accent-900"
              >
                <p className="font-semibold">
                  Tentativas de pagamento com cartão temporariamente bloqueadas
                </p>
                <p>
                  Por segurança, novas tentativas com cartão para este pedido
                  estarão disponíveis a partir de{" "}
                  <strong>
                    {formatDateTimeBr(new Date(cardLockedUntilIso!))}
                  </strong>
                  .
                  {pixAvailable
                    ? " Se preferir, você pode concluir o pagamento via Pix."
                    : ""}
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label
                    htmlFor="card-installments-select"
                    className="block text-sm font-semibold text-ink"
                  >
                    Parcelamento
                  </label>
                  <select
                    id="card-installments-select"
                    data-testid="card-installments-select"
                    value={selectedInstallments}
                    disabled={cardSubmitting}
                    onChange={(e) =>
                      setSelectedInstallments(Number(e.target.value))
                    }
                    className="min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
                  >
                    {cardConfig.installments.map((opt) => (
                      <option key={opt.count} value={opt.count}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <CardCapture
                  provider={cardConfig.provider}
                  disabled={!isLinkValid || isCardLocked}
                  submitting={cardSubmitting}
                  cieloSop={cieloSopState}
                  cieloScriptStatus={cieloScriptStatus}
                  cieloTokenConsumed={cieloTokenConsumed}
                  cieloTokenDeadlineMs={cieloTokenDeadlineMs}
                  onCieloTokenConsumed={handleCieloTokenConsumed}
                  onRefreshCieloToken={handleRefreshCieloToken}
                  onTokenReady={handleCardTokenReady}
                  onError={(msg) => setErrorMessage(msg)}
                  onSwitchToPix={
                    pixAvailable
                      ? () => {
                          setActiveTab("pix");
                          setErrorMessage(null);
                        }
                      : undefined
                  }
                />
              </>
            )}
          </section>
        )}

      {/* Pix Tab Panel (wraps initial, PENDING, and EXPIRED states so #panel-pix always exists) */}
      {activeTab === "pix" &&
        payment?.status !== "PAID" &&
        !isCardInReview &&
        isLinkValid && (
          <div
            id="panel-pix"
            role={showMethodTabs ? "tabpanel" : undefined}
            aria-labelledby={showMethodTabs ? "tab-pix" : undefined}
          >
            {/* State 3: Initial Pix (no active Pix yet) */}
            {(payment === null || payment.method !== "pix") && (
              <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
                <h2 className="font-display text-lg font-bold text-ink">
                  Pagar com Pix
                </h2>
                <p className="text-sm text-ink-muted">
                  Clique no botão abaixo para gerar o QR Code e o código copia e
                  cola do Pix no valor exato de{" "}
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
            {payment?.method === "pix" &&
              payment.status === "PENDING" &&
              !isPixCountdownExpired && (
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
              payment.method === "pix" &&
              isPixExpiredState && (
                <section
                  aria-live="polite"
                  className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
                >
                  <h2 className="font-display text-lg font-bold text-ink">
                    Código Pix expirado
                  </h2>
                  <p className="text-sm text-ink-muted">
                    O tempo deste código Pix terminou, mas o link do seu pedido
                    ainda está válido. Gere um novo código Pix para concluir o
                    pagamento.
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
        )}
    </div>
  );
}
