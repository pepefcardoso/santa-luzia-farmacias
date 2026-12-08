"use client";

import { useState } from "react";
import { Button } from "@/app/_ui";
import type { CardCaptureProps } from "@/modules/payments/dto";

type FakeCardScenario = "approve" | "decline" | "review" | "3ds";

const SCENARIO_OPTIONS: ReadonlyArray<{
  value: FakeCardScenario;
  label: string;
  description: string;
}> = [
  {
    value: "approve",
    label: "Aprovado imediatamente",
    description: "Simula aprovação instantânea da operadora.",
  },
  {
    value: "decline",
    label: "Recusado pela operadora",
    description: "Simula recusa com mensagem genérica.",
  },
  {
    value: "review",
    label: "Em análise antifraude",
    description: "Fica em análise até confirmação por evento/reconciliação.",
  },
  {
    value: "3ds",
    label: "Exige autenticação (3DS)",
    description: "Tratado como falha genérica (3DS fora do escopo V1).",
  },
];

/**
 * Test-only fake card capture component (F3c-01 0.4a, 0.4b).
 * Produces ONLY an opaque token (`tok_fake_<scenario>_<uuid>`); never renders inputs
 * that submit PAN, CVV, expiry, or cardholder data to our server.
 */
export function FakeCardCapture({
  disabled = false,
  submitting = false,
  onTokenReady,
}: CardCaptureProps) {
  const [scenario, setScenario] = useState<FakeCardScenario>("approve");

  function handleGenerateToken() {
    if (disabled || submitting) return;
    const token = `tok_fake_${scenario}_${window.crypto.randomUUID()}`;
    onTokenReady({
      token,
      brand: "visa",
      last4: "4242",
    });
  }

  return (
    <div
      data-testid="fake-card-capture"
      className="space-y-4 rounded-lg border border-dashed border-brand-300 bg-surface p-4"
    >
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-brand-800">
          Simulador de cartão (ambiente de teste)
        </p>
        <p className="mt-1 text-xs text-ink-muted">
          Nenhum dado real de cartão é coletado ou enviado ao servidor. Escolha
          o resultado simulado para gerar um token opaco.
        </p>
      </div>

      <fieldset className="space-y-2" disabled={disabled || submitting}>
        <legend className="text-sm font-semibold text-ink">
          Cenário de simulação
        </legend>
        {SCENARIO_OPTIONS.map((opt) => (
          <label
            key={opt.value}
            className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border border-brand-200 bg-white p-3 text-sm hover:border-brand-500"
          >
            <input
              type="radio"
              name="fake-card-scenario"
              value={opt.value}
              checked={scenario === opt.value}
              onChange={() => setScenario(opt.value)}
              className="mt-1 h-4 w-4 accent-brand-700"
            />
            <span>
              <span className="block font-semibold text-ink">{opt.label}</span>
              <span className="block text-xs text-ink-muted">
                {opt.description}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      <Button
        type="button"
        data-testid="card-pay-submit"
        className="w-full min-h-[44px] sm:w-auto"
        disabled={disabled || submitting}
        onClick={handleGenerateToken}
      >
        {submitting ? "Processando pagamento..." : "Pagar com cartão"}
      </Button>
    </div>
  );
}
