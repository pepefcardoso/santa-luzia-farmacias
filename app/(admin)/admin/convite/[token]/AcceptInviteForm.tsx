"use client";

import { useActionState } from "react";
import { staffAcceptInviteAction } from "../../actions";

export function AcceptInviteForm({ token }: { token: string }) {
  const [state, formAction, isPending] = useActionState(
    staffAcceptInviteAction,
    null,
  );

  const error = state && !state.ok ? state.error : null;
  const nameError = error?.fieldErrors?.name?.[0];
  const passwordError = error?.fieldErrors?.password?.[0];

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
      <input type="hidden" name="token" value={token} />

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
          htmlFor="invite-name"
          className="block text-sm font-medium text-slate-800"
        >
          Nome completo
        </label>
        <input
          id="invite-name"
          name="name"
          type="text"
          autoComplete="name"
          required
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? "invite-name-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {nameError ? (
          <p id="invite-name-error" className="mt-1 text-xs text-red-700">
            {nameError}
          </p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="invite-password"
          className="block text-sm font-medium text-slate-800"
        >
          Senha (mínimo de 12 caracteres)
        </label>
        <input
          id="invite-password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          required
          aria-invalid={Boolean(passwordError)}
          aria-describedby={passwordError ? "invite-password-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {passwordError ? (
          <p id="invite-password-error" className="mt-1 text-xs text-red-700">
            {passwordError}
          </p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {isPending ? "Ativando conta..." : "Aceitar convite e continuar"}
      </button>
    </form>
  );
}
