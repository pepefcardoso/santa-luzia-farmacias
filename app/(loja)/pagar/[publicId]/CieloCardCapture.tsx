"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui";
import type { CardCaptureProps } from "@/modules/payments/dto";
import {
  buildCieloSopOptions,
  CIELO_SOP_CSS_CLASSES,
  CIELO_SOP_ERROR_MESSAGES,
  extractValidCieloPaymentToken,
  isCieloSopTokenNearExpiry,
  mapCieloSopErrorToMessage,
  normalizeCieloCardNumber,
  normalizeCieloCvv,
  normalizeCieloExpiration,
  normalizeCieloHolderName,
  type CieloSopWindow,
} from "./cielo-sop-helpers";

const SOP_CLIENT_TIMEOUT_MS = 15_000;

// Module-level guard matching the vendored script's global `bpsilentOptions`:
// prevents starting a second SOP XHR while a previous (possibly timed-out) XHR is
// still live, even if the user switches tabs (unmounts/remounts CieloCardCapture).
let globalSopXhrInFlight = false;
const sopInFlightListeners = new Set<(inFlight: boolean) => void>();

function setGlobalSopXhrInFlight(inFlight: boolean): void {
  globalSopXhrInFlight = inFlight;
  for (const listener of sopInFlightListeners) {
    listener(inFlight);
  }
}

export type CieloSopTokenRefreshOutcome =
  | {
      readonly ok: true;
      readonly accessToken: string;
      readonly deadlineMonotonicMs: number | null;
    }
  | {
      readonly ok: false;
      readonly locked?: boolean;
      readonly stale?: boolean;
      readonly message?: string;
    };

export interface CieloCardCaptureProps extends CardCaptureProps {
  readonly scriptStatus?: "loading" | "ready" | "error";
  readonly tokenConsumed?: boolean;
  readonly tokenDeadlineMs?: number | null;
  readonly onTokenConsumed?: () => void;
  readonly onRefreshAccessToken?: () => Promise<CieloSopTokenRefreshOutcome>;
}

/**
 * Cielo Silent Order Post (SOP) client-side card capture widget (F3c-04, SAQ A-EP).
 *
 * Security invariants:
 * - Uses Cielo's official self-hosted `silentorderpost-1.0.min.js` (`window.bpSop_silentOrderPost`).
 * - Inputs intentionally have NO `name` attribute, live outside any `<form action>`, and use
 *   uncontrolled DOM refs (never persisted in React state).
 * - Hidden mirror inputs carrying the exact `.bp-sop-*` classes receive normalized values
 *   immediately before calling `bpSop_silentOrderPost` and are cleared synchronously right after.
 * - All visible and mirror card inputs are cleared (`value = ""`) on success, error, invalid,
 *   timeout, and component unmount (AC-5).
 * - Never displays, logs, or stores PAN, CVV, token, or error messages returned by the script.
 */
export function CieloCardCapture({
  disabled = false,
  submitting = false,
  cieloSop,
  scriptStatus = "ready",
  tokenConsumed = false,
  tokenDeadlineMs = null,
  onTokenConsumed,
  onRefreshAccessToken,
  onTokenReady,
  onError,
  onSwitchToPix,
}: CieloCardCaptureProps) {
  const holderRef = useRef<HTMLInputElement | null>(null);
  const numberRef = useRef<HTMLInputElement | null>(null);
  const expRef = useRef<HTMLInputElement | null>(null);
  const cvvRef = useRef<HTMLInputElement | null>(null);

  const sopHolderRef = useRef<HTMLInputElement | null>(null);
  const sopNumberRef = useRef<HTMLInputElement | null>(null);
  const sopExpRef = useRef<HTMLInputElement | null>(null);
  const sopCvvRef = useRef<HTMLInputElement | null>(null);

  const timeoutRef = useRef<number | null>(null);
  const activeRequestIdRef = useRef(0);

  const [tokenizing, setTokenizing] = useState(false);
  const [sopAwaitingSettlement, setSopAwaitingSettlement] = useState(
    () => globalSopXhrInFlight,
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [tokenRefreshFailed, setTokenRefreshFailed] = useState(false);

  const isConfigured = Boolean(cieloSop?.accessToken);
  const hasSopGlobal =
    typeof window !== "undefined" &&
    typeof (window as CieloSopWindow).bpSop_silentOrderPost === "function";
  const isScriptLoading = scriptStatus === "loading" && !hasSopGlobal;
  const isBusy = disabled || submitting || tokenizing || sopAwaitingSettlement;

  useEffect(() => {
    const listener = (inFlight: boolean) => {
      if (!inFlight) {
        setSopAwaitingSettlement(false);
      }
    };
    sopInFlightListeners.add(listener);
    return () => {
      sopInFlightListeners.delete(listener);
    };
  }, []);

  const clearSopMirrorInputs = useCallback(() => {
    if (sopHolderRef.current) sopHolderRef.current.value = "";
    if (sopNumberRef.current) sopNumberRef.current.value = "";
    if (sopExpRef.current) sopExpRef.current.value = "";
    if (sopCvvRef.current) sopCvvRef.current.value = "";
  }, []);

  const clearAllCardInputs = useCallback(() => {
    clearSopMirrorInputs();
    if (holderRef.current) holderRef.current.value = "";
    if (numberRef.current) numberRef.current.value = "";
    if (expRef.current) expRef.current.value = "";
    if (cvvRef.current) cvvRef.current.value = "";
  }, [clearSopMirrorInputs]);

  const clearPendingTimeout = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  // AC-5 & FIX-F: Capture DOM input references inside effect body because React 19 clears
  // ref.current before running useEffect cleanups; zero every detached input on unmount.
  useEffect(() => {
    const capturedInputs = [
      holderRef.current,
      numberRef.current,
      expRef.current,
      cvvRef.current,
      sopHolderRef.current,
      sopNumberRef.current,
      sopExpRef.current,
      sopCvvRef.current,
    ];
    return () => {
      activeRequestIdRef.current += 1;
      clearPendingTimeout();
      clearAllCardInputs();
      for (const el of capturedInputs) {
        if (el) el.value = "";
      }
    };
  }, [clearAllCardInputs, clearPendingTimeout]);

  function reportError(message: string) {
    setLocalError(message);
    onError?.(message);
  }

  async function handleTokenizeAndPay() {
    if (isBusy || isScriptLoading || globalSopXhrInFlight) return;
    setLocalError(null);
    setTokenRefreshFailed(false);

    if (!isConfigured || !cieloSop?.accessToken) {
      clearAllCardInputs();
      reportError(CIELO_SOP_ERROR_MESSAGES.serviceUnavailable);
      return;
    }

    const sopFn =
      typeof window !== "undefined"
        ? (window as CieloSopWindow).bpSop_silentOrderPost
        : undefined;

    if (scriptStatus === "error" || typeof sopFn !== "function") {
      clearAllCardInputs();
      reportError(CIELO_SOP_ERROR_MESSAGES.scriptUnavailable);
      return;
    }

    const normalizedHolder = normalizeCieloHolderName(
      holderRef.current?.value ?? "",
    );
    const normalizedNumber = normalizeCieloCardNumber(
      numberRef.current?.value ?? "",
    );
    const normalizedExp = normalizeCieloExpiration(expRef.current?.value ?? "");
    const normalizedCvv = normalizeCieloCvv(cvvRef.current?.value ?? "");

    if (!normalizedHolder) {
      reportError("Informe o nome impresso no cartão.");
      return;
    }
    if (!normalizedNumber) {
      reportError("Confira o número do cartão informado.");
      return;
    }
    if (!normalizedExp) {
      reportError("Informe a validade do cartão no formato MM/AAAA.");
      return;
    }
    if (!normalizedCvv) {
      reportError("Confira o código de segurança (CVV) do cartão.");
      return;
    }

    let effectiveAccessToken = cieloSop.accessToken;
    const nowMonotonicMs =
      typeof performance !== "undefined" ? performance.now() : 0;
    const needsFreshToken =
      tokenConsumed ||
      !effectiveAccessToken ||
      isCieloSopTokenNearExpiry(tokenDeadlineMs, nowMonotonicMs);

    if (needsFreshToken) {
      if (!onRefreshAccessToken) {
        clearAllCardInputs();
        setTokenRefreshFailed(true);
        reportError(CIELO_SOP_ERROR_MESSAGES.tokenRefreshFailed);
        return;
      }

      // Keep all DOM card inputs (visible and .bp-sop-* mirrors) cleared while renewing token (REV-1)
      clearAllCardInputs();
      setTokenizing(true);
      activeRequestIdRef.current += 1;
      const refreshRequestId = activeRequestIdRef.current;

      let refreshResult: CieloSopTokenRefreshOutcome;
      try {
        refreshResult = await onRefreshAccessToken();
      } catch {
        refreshResult = {
          ok: false,
          message: CIELO_SOP_ERROR_MESSAGES.tokenRefreshFailed,
        };
      }

      if (activeRequestIdRef.current !== refreshRequestId) {
        return;
      }

      if (!refreshResult.ok) {
        setTokenizing(false);
        if (!refreshResult.locked && !refreshResult.stale) {
          setTokenRefreshFailed(true);
          reportError(
            refreshResult.message ??
              CIELO_SOP_ERROR_MESSAGES.tokenRefreshFailed,
          );
        }
        return;
      }

      effectiveAccessToken = refreshResult.accessToken;
    }

    if (
      !sopHolderRef.current ||
      !sopNumberRef.current ||
      !sopExpRef.current ||
      !sopCvvRef.current
    ) {
      clearAllCardInputs();
      setTokenizing(false);
      reportError(CIELO_SOP_ERROR_MESSAGES.genericFailure);
      return;
    }

    // Populate normalized hidden inputs read by silentorderpost-1.0.min.js
    sopHolderRef.current.value = normalizedHolder;
    sopNumberRef.current.value = normalizedNumber;
    sopExpRef.current.value = normalizedExp;
    sopCvvRef.current.value = normalizedCvv;

    activeRequestIdRef.current += 1;
    const requestId = activeRequestIdRef.current;
    setGlobalSopXhrInFlight(true);
    setTokenizing(true);

    clearPendingTimeout();
    timeoutRef.current = window.setTimeout(() => {
      if (activeRequestIdRef.current !== requestId) return;
      // Invalidate this request so a late onSuccess never charges a stale card,
      // mark token consumed (conservative REV-1), AND keep retries locked until
      // reload or XHR settlement so global bpsilentOptions is never overwritten (REV-2).
      onTokenConsumed?.();
      activeRequestIdRef.current += 1;
      clearAllCardInputs();
      setTokenizing(false);
      setSopAwaitingSettlement(true);
      reportError(CIELO_SOP_ERROR_MESSAGES.stuckAwaitingSettlement);
    }, SOP_CLIENT_TIMEOUT_MS);

    const options = buildCieloSopOptions(
      {
        environment: cieloSop.environment,
        provider: cieloSop.provider,
        accessToken: effectiveAccessToken,
      },
      {
        onSuccess: (payload) => {
          setGlobalSopXhrInFlight(false);
          onTokenConsumed?.();
          if (activeRequestIdRef.current !== requestId) return;
          clearPendingTimeout();
          const token = extractValidCieloPaymentToken(payload);
          clearAllCardInputs();
          setTokenizing(false);

          if (!token) {
            reportError(CIELO_SOP_ERROR_MESSAGES.genericFailure);
            return;
          }

          onTokenReady({ token });
        },
        onError: (error) => {
          setGlobalSopXhrInFlight(false);
          onTokenConsumed?.();
          if (activeRequestIdRef.current !== requestId) return;
          clearPendingTimeout();
          clearAllCardInputs();
          setTokenizing(false);
          reportError(mapCieloSopErrorToMessage(error));
        },
        onInvalid: () => {
          // Local script validation (no XHR sent to Cielo): AccessToken is NOT consumed (REV-1)
          setGlobalSopXhrInFlight(false);
          if (activeRequestIdRef.current !== requestId) return;
          clearPendingTimeout();
          clearAllCardInputs();
          setTokenizing(false);
          reportError(CIELO_SOP_ERROR_MESSAGES.invalidFields);
        },
      },
    );

    try {
      sopFn(options);
    } catch {
      setGlobalSopXhrInFlight(false);
      if (activeRequestIdRef.current === requestId) {
        clearPendingTimeout();
        clearAllCardInputs();
        setTokenizing(false);
        reportError(CIELO_SOP_ERROR_MESSAGES.genericFailure);
      }
    } finally {
      // Script reads mirror inputs synchronously before sending XHR; clear immediately
      clearSopMirrorInputs();
    }
  }

  if (!isConfigured || scriptStatus === "error") {
    return (
      <div
        role="status"
        data-testid="cielo-card-unavailable"
        className="space-y-3 rounded-lg border border-brand-200 bg-surface p-4 text-sm text-ink-muted"
      >
        <p>
          {scriptStatus === "error"
            ? CIELO_SOP_ERROR_MESSAGES.scriptUnavailable
            : "O pagamento com cartão de crédito via Cielo ainda não está totalmente habilitado neste ambiente. Se preferir, utilize o pagamento via Pix."}
        </p>
        {onSwitchToPix && (
          <Button
            type="button"
            variant="secondary"
            data-testid="cielo-fallback-pix"
            className="min-h-[44px]"
            onClick={onSwitchToPix}
          >
            Pagar com Pix
          </Button>
        )}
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

      {/* Hidden mirror inputs read by silentorderpost-1.0.min.js (no `name`, cleared immediately) */}
      <input
        ref={sopHolderRef}
        type="hidden"
        aria-hidden="true"
        tabIndex={-1}
        className={CIELO_SOP_CSS_CLASSES.holderName}
      />
      <input
        ref={sopNumberRef}
        type="hidden"
        aria-hidden="true"
        tabIndex={-1}
        className={CIELO_SOP_CSS_CLASSES.cardNumber}
      />
      <input
        ref={sopExpRef}
        type="hidden"
        aria-hidden="true"
        tabIndex={-1}
        className={CIELO_SOP_CSS_CLASSES.expirationDate}
      />
      <input
        ref={sopCvvRef}
        type="hidden"
        aria-hidden="true"
        tabIndex={-1}
        className={CIELO_SOP_CSS_CLASSES.cvv}
      />

      {(localError || sopAwaitingSettlement) && (
        <div
          role="alert"
          data-testid="cielo-card-local-error"
          className="space-y-2 rounded-lg border border-accent-700/30 bg-accent-50 p-3 text-xs font-medium text-accent-900"
        >
          <p>
            {sopAwaitingSettlement
              ? CIELO_SOP_ERROR_MESSAGES.stuckAwaitingSettlement
              : localError}
          </p>
          {(sopAwaitingSettlement || (tokenRefreshFailed && onSwitchToPix)) && (
            <div className="flex flex-wrap gap-2">
              {sopAwaitingSettlement && (
                <Button
                  type="button"
                  variant="secondary"
                  data-testid="cielo-reload-page"
                  className="min-h-[44px]"
                  onClick={() => window.location.reload()}
                >
                  Recarregar página
                </Button>
              )}
              {onSwitchToPix && (
                <Button
                  type="button"
                  variant="secondary"
                  data-testid={
                    sopAwaitingSettlement
                      ? "cielo-timeout-fallback-pix"
                      : "cielo-refresh-fallback-pix"
                  }
                  className="min-h-[44px]"
                  onClick={onSwitchToPix}
                >
                  Pagar com Pix
                </Button>
              )}
            </div>
          )}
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
            ref={holderRef}
            id="cielo-card-holder"
            type="text"
            autoComplete="cc-name"
            disabled={isBusy}
            placeholder="Como está escrito no cartão"
            className="min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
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
            ref={numberRef}
            id="cielo-card-number"
            type="text"
            inputMode="numeric"
            autoComplete="cc-number"
            disabled={isBusy}
            placeholder="0000 0000 0000 0000"
            className="min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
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
              ref={expRef}
              id="cielo-card-exp"
              type="text"
              inputMode="numeric"
              autoComplete="cc-exp"
              disabled={isBusy}
              placeholder="12/2030"
              className="min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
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
              ref={cvvRef}
              id="cielo-card-cvv"
              type="password"
              inputMode="numeric"
              autoComplete="cc-csc"
              maxLength={4}
              disabled={isBusy}
              placeholder="123"
              className="min-h-[44px] w-full rounded-lg border border-brand-300 bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
            />
          </div>
        </div>
      </div>

      <Button
        type="button"
        data-testid="card-pay-submit"
        className="w-full min-h-[44px] sm:w-auto"
        disabled={isBusy || isScriptLoading}
        onClick={handleTokenizeAndPay}
      >
        {tokenizing || submitting
          ? "Processando pagamento..."
          : isScriptLoading
            ? "Carregando módulo de cartão..."
            : "Pagar com cartão"}
      </Button>
    </div>
  );
}
