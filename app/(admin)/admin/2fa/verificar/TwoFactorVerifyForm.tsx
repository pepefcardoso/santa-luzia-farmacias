"use client";

import { useActionState, useState } from "react";
import { staffVerifyTwoFactorAction } from "../../actions";

export function TwoFactorVerifyForm() {
  const [mode, setMode] = useState<"totp" | "backup">("totp");
  const [state, formAction, isPending] = useActionState(
    staffVerifyTwoFactorAction,
    null,
  );
  const error = state && !state.ok ? state.error : null;

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
      <input type="hidden" name="mode" value={mode} />

      {error?.message ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error.message}
        </div>
      ) : null}

      <div>
        <label
          htmlFor="staff-2fa-code"
          className="block text-sm font-medium text-slate-800"
        >
          {mode === "totp"
            ? "Código de 6 dígitos do autenticador"
            : "Código de recuperação"}
        </label>
        <input
          id="staff-2fa-code"
          name="code"
          type="text"
          inputMode={mode === "totp" ? "numeric" : "text"}
          autoComplete="one-time-code"
          required
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-base tracking-widest text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {isPending ? "Validando..." : "Confirmar e entrar"}
      </button>

      <div className="pt-2 text-center">
        <button
          type="button"
          onClick={() => setMode(mode === "totp" ? "backup" : "totp")}
          className="text-sm text-teal-700 hover:underline"
        >
          {mode === "totp"
            ? "Usar um código de recuperação"
            : "Usar o código do aplicativo autenticador"}
        </button>
      </div>
    </form>
  );
}
