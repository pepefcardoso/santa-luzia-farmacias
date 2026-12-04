"use client";

import { useActionState } from "react";
import {
  staffConfirmTotpAction,
  staffStartTotpAction,
} from "../../actions";
import { StaffSignOutButton } from "../../StaffSignOutButton";

export function TwoFactorSetupForm() {
  const [startState, startAction, isStarting] = useActionState(
    staffStartTotpAction,
    null,
  );
  const [confirmState, confirmAction, isConfirming] = useActionState(
    staffConfirmTotpAction,
    null,
  );

  const startError = startState && !startState.ok ? startState.error : null;
  const setupData = startState?.ok ? startState.value : null;
  const confirmError =
    confirmState && !confirmState.ok ? confirmState.error : null;

  return (
    <div className="mt-6 space-y-6">
      {!setupData ? (
        <form action={startAction} className="space-y-4" noValidate>
          {startError?.message ? (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {startError.message}
            </div>
          ) : null}

          <div>
            <label
              htmlFor="totp-setup-password"
              className="block text-sm font-medium text-slate-800"
            >
              Confirme sua senha para gerar a chave 2FA
            </label>
            <input
              id="totp-setup-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
            />
          </div>

          <button
            type="submit"
            disabled={isStarting}
            className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
          >
            {isStarting ? "Gerando chave..." : "Gerar chave do autenticador"}
          </button>
        </form>
      ) : (
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
            <p className="font-semibold text-slate-900">
              1. Adicione esta chave ao seu aplicativo autenticador
            </p>
            <p className="mt-2 text-xs text-slate-600">Chave manual (Base32):</p>
            <code
              data-testid="totp-manual-secret"
              className="mt-1 block break-all rounded bg-white px-2.5 py-2 font-mono text-sm text-slate-900 ring-1 ring-slate-200"
            >
              {setupData.manualSecret}
            </code>
            <p className="mt-2 text-xs text-slate-600">URI otpauth:</p>
            <code
              data-testid="totp-uri"
              className="mt-1 block break-all rounded bg-white px-2.5 py-1.5 font-mono text-xs text-slate-700 ring-1 ring-slate-200"
            >
              {setupData.totpURI}
            </code>
          </div>

          {setupData.backupCodes.length > 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
              <p className="font-semibold text-amber-950">
                2. Guarde seus códigos de recuperação (exibidos uma única vez)
              </p>
              <ul
                data-testid="backup-codes-list"
                className="mt-2 grid grid-cols-2 gap-2 font-mono text-xs text-amber-950"
              >
                {setupData.backupCodes.map((code) => (
                  <li
                    key={code}
                    className="rounded bg-white px-2 py-1 text-center ring-1 ring-amber-200"
                  >
                    {code}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <form action={confirmAction} className="space-y-4" noValidate>
            {confirmError?.message ? (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
              >
                {confirmError.message}
              </div>
            ) : null}

            <div>
              <label
                htmlFor="totp-confirm-code"
                className="block text-sm font-medium text-slate-800"
              >
                3. Digite o código de 6 dígitos do autenticador
              </label>
              <input
                id="totp-confirm-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-base tracking-widest text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
              />
            </div>

            <button
              type="submit"
              disabled={isConfirming}
              className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {isConfirming ? "Confirmando..." : "Ativar 2FA e entrar"}
            </button>
          </form>
        </div>
      )}

      <StaffSignOutButton variant="link" />
    </div>
  );
}
