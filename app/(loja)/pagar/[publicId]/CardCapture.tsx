"use client";

import type {
  CardCaptureProps,
  PaymentProviderName,
} from "@/modules/payments/dto";
import { CieloCardCapture } from "./CieloCardCapture";
import { FakeCardCapture } from "./FakeCardCapture";

export interface ProviderCardCaptureProps extends CardCaptureProps {
  readonly provider: PaymentProviderName;
  readonly cieloScriptStatus?: "loading" | "ready" | "error";
}

/**
 * Provider-agnostic CardCapture boundary (F3c-01 0.4b).
 * Dispatches to the active provider's hosted-field/SDK capture component.
 * Real PagBank (F3c-02) and Cielo (F3c-03/F3c-04) capture widgets plug in here without
 * changing the surrounding payment page or Server Action contract.
 */
export function CardCapture({
  provider,
  cieloScriptStatus,
  ...props
}: ProviderCardCaptureProps) {
  if (provider === "fake") {
    return <FakeCardCapture {...props} />;
  }

  if (provider === "cielo") {
    return <CieloCardCapture {...props} scriptStatus={cieloScriptStatus} />;
  }

  return (
    <div
      role="status"
      className="rounded-lg border border-brand-200 bg-surface p-4 text-sm text-ink-muted"
    >
      A captura de cartão para o provedor selecionado ainda não está disponível
      neste ambiente.
    </div>
  );
}
