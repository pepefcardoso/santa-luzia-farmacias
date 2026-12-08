"use client";

import { useState } from "react";
import { Button } from "@/app/_ui";
import type { CardCaptureProps } from "@/modules/payments/dto";

const ALLOWED_CIELO_SOP_ORIGINS = new Set([
  "https://transaction.pagador.com.br",
  "https://transactionsandbox.pagador.com.br",
]);

function isAllowedCieloSopUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return (
      parsed.protocol === "https:" && ALLOWED_CIELO_SOP_ORIGINS.has(parsed.origin)
    );
  } catch {
    return false;
  }
}

/**
 * Cielo Silent Order Post (SOP) client-side card capture widget (F3c-03, SAQ A-EP).
 *
 * Security invariants:
 * - Inputs intentionally have NO `name` attribute and live outside any `<form action>` so the
 *   browser can NEVER natively submit PAN/CVV/expiry/holder to our application server.
 * - Uses official Cielo SOP CSS classes (`bp-sop-*`) and posts card fields DIRECTLY from the
 *   browser to Cielo/Braspag's SOP endpoint (`https://transaction[sandbox].pagador.com.br`),
 *   receiving an ephemeral single-use `PaymentToken` (GUID, 20 min TTL).
 * - Immediately clears PAN/CVV/expiry/holder from React state before forwarding ONLY the opaque
 *   `PaymentToken` to `onTokenReady` (which calls `startCardPaymentAction`).
 */
export function CieloCardCapture({
  disabled = false,
  submitting = false,
  cieloSop,
  onTokenReady,
  onError,
}: CardCaptureProps) {
  const [holderName, setHolderName] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [expiration, setExpiration] = useState("");
  const [securityCode, setSecurityCode] = useState("");
  const [tokenizing, setTokenizing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const isConfigured =
    Boolean(cieloSop?.accessToken) &&
    Boolean(cieloSop?.tokenizeUrl) &&
    isAllowedCieloSopUrl(cieloSop?.tokenizeUrl ?? "");

  const isBusy = disabled || submitting || tokenizing;

  function reportError(message: string) {
    setLocalError(message);
    onError?.(message);
  }

  async function handleTokenizeAndPay() {
    if (isBusy) return;
    setLocalError(null);

    if (!isConfigured || !cieloSop?.accessToken) {
      reportError(
        "Pagamento com cartão temporariamente indisponível. Tente novamente em instantes ou use Pix.",
      );
      return;
    }

    const digits = cardNumber.replace(/\D/g, "");
    const trimmedHolder = holderName.trim();
    const trimmedExp = expiration.trim();
    const trimmedCvv = securityCode.replace(/\D/g, "");

    if (trimmedHolder.length < 3) {
      reportError("Informe o nome impresso no cartão.");
      return;
    }
    if (digits.length < 13 || digits.length > 19) {
      reportError("Confira o número do cartão informado.");
      return;
    }
    if (!/^(0[1-9]|1[0-2])\/(\d{2}|\d{4})$/.test(trimmedExp)) {
      reportError("Informe a validade do cartão no formato MM/AAAA.");
      return;
    }
    if (trimmedCvv.length < 3 || trimmedCvv.length > 4) {
      reportError("Confira o código de segurança (CVV) do cartão.");
      return;
    }

    // Normalize MM/YY to MM/YYYY expected by Cielo SOP
    const [mm, yyOrYyyy] = trimmedExp.split("/");
    const normalizedExp =
      yyOrYyyy && yyOrYyyy.length === 2 ? `${mm}/20${yyOrYyyy}` : trimmedExp;

    setTokenizing(true);
    try {
      const response = await fetch(cieloSop.tokenizeUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          AccessToken: cieloSop.accessToken,
          HolderName: trimmedHolder,
          RawNumber: digits,
          Expiration: normalizedExp,
          SecurityCode: trimmedCvv,
          CardType: "creditCard",
          EnableBinQuery: false,
          EnableVerifyCard: false,
        }),
      });

      const data = (await response.json().catch(() => null)) as {
        PaymentToken?: string;
        Brand?: string;
      } | null;

      if (!response.ok || !data?.PaymentToken) {
        reportError(
          "Não foi possível validar os dados do cartão. Confira as informações ou use outro cartão.",
        );
        return;
      }

      const opaqueToken = data.PaymentToken;
      const last4 = digits.slice(-4);

      // Clear sensitive card inputs from client memory before notifying parent
      setCardNumber("");
      setSecurityCode("");
      setExpiration("");
      setHolderName("");

      onTokenReady({
        token: opaqueToken,
        brand: data.Brand,
        last4,
      });
    } catch {
      reportError(
        "Falha na comunicação com a operadora de cartão. Tente novamente em instantes.",
      );
    } finally {
      setTokenizing(false);
    }
  }

  if (!isConfigured) {
    return (
      <div
        role="status"
        data-testid="cielo-card-unavailable"
        className="rounded-lg border border-brand-200 bg-surface p-4 text-sm text-ink-muted"
      >
        O pagamento com cartão de crédito via Cielo ainda não está totalmente
        habilitado neste ambiente. Se preferir, utilize o pagamento via Pix.
      </div>
    );
  }

  return (
    <div
      data-testid="cielo-card-capture"
      className="space-y-4 rounded-lg border border-brand-200 bg-surface p-4"
    >
      <p className="text-xs text-ink-muted">
        Seus dados de cartão são enviados diretamente para a Cielo de forma
        criptografada e nunca trafegam pelo servidor da farmácia.
      </p>

      {localError && (
        <div
          role="alert"
          className="rounded-lg border border-accent-700/30 bg-accent-50 p-3 text-xs font-medium text-accent-900"
        >
          {localError}
        </div>
      )}

      <div className="space-y-3">
        <div className="space-y-1">
          <label
            htmlFor="cielo-card-holder"
            className="block text-sm font-semibold text-ink"
          >
            Nome impresso no cartão
          </label>
          <input
            id="cielo-card-holder"
            type="text"
            autoComplete="cc-name"
            disabled={isBusy}
            value={holderName}
            onChange={(e) => setHolderName(e.target.value)}
            placeholder="Como está escrito no cartão"
            className="bp-sop-cardholdername min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor="cielo-card-number"
            className="block text-sm font-semibold text-ink"
          >
            Número do cartão
          </label>
          <input
            id="cielo-card-number"
            type="text"
            inputMode="numeric"
            autoComplete="cc-number"
            disabled={isBusy}
            value={cardNumber}
            onChange={(e) => setCardNumber(e.target.value)}
            placeholder="0000 0000 0000 0000"
            className="bp-sop-cardnumber min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="cielo-card-exp"
              className="block text-sm font-semibold text-ink"
            >
              Validade (MM/AAAA)
            </label>
            <input
              id="cielo-card-exp"
              type="text"
              inputMode="numeric"
              autoComplete="cc-exp"
              disabled={isBusy}
              value={expiration}
              onChange={(e) => setExpiration(e.target.value)}
              placeholder="12/2030"
              className="bp-sop-cardexpirationdate min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="cielo-card-cvv"
              className="block text-sm font-semibold text-ink"
            >
              CVV
            </label>
            <input
              id="cielo-card-cvv"
              type="password"
              inputMode="numeric"
              autoComplete="cc-csc"
              maxLength={4}
              disabled={isBusy}
              value={securityCode}
              onChange={(e) => setSecurityCode(e.target.value)}
              placeholder="123"
              className="bp-sop-cardsecuritycode min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
            />
          </div>
        </div>
      </div>

      <Button
        type="button"
        data-testid="card-pay-submit"
        className="w-full min-h-[44px] sm:w-auto"
        disabled={isBusy}
        onClick={handleTokenizeAndPay}
      >
        {tokenizing || submitting
          ? "Processando pagamento..."
          : "Pagar com cartão"}
      </Button>
    </div>
  );
}
