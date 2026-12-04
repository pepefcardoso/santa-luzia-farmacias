"use client";

import Link from "next/link";
import { useActionState } from "react";
import { staffResetPasswordAction } from "../actions";

export function StaffResetPasswordForm({ token }: { token: string }) {
  const [state, formAction, isPending] = useActionState(
    staffResetPasswordAction,
    null,
  );

  const successMessage = state?.ok ? state.value.message : null;
  const error = state && !state.ok ? state.error : null;
  const passwordError = error?.fieldErrors?.newPassword?.[0];

  if (!token) {
    return (
      <div className="mt-6 space-y-4">
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          Link de redefinição inválido ou incompleto.
        </div>
        <Link
          href="/admin/esqueci-senha"
          className="inline-block text-sm text-teal-700 hover:underline"
        >
          Solicitar novo link
        </Link>
      </div>
    );
  }

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
      <input type="hidden" name="token" value={token} />

      {successMessage ? (
        <div
          role="status"
          className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900"
        >
          <p>{successMessage}</p>
          <p className="mt-2">
            <Link
              href="/admin/login"
              className="font-semibold text-teal-800 underline"
            >
              Ir para o login
            </Link>
          </p>
        </div>
      ) : null}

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
          htmlFor="staff-reset-password"
          className="block text-sm font-medium text-slate-800"
        >
          Nova senha (mínimo de 12 caracteres)
        </label>
        <input
          id="staff-reset-password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          minLength={12}
          required
          aria-invalid={Boolean(passwordError)}
          aria-describedby={
            passwordError ? "staff-reset-password-error" : undefined
          }
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {passwordError ? (
          <p
            id="staff-reset-password-error"
            className="mt-1 text-xs text-red-700"
          >
            {passwordError}
          </p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {isPending ? "Salvando..." : "Redefinir senha"}
      </button>
    </form>
  );
}
