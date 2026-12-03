"use client";

import Link from "next/link";
import { useActionState } from "react";
import { forgotPasswordAction } from "../actions";

export function ForgotPasswordForm() {
  const [state, formAction, isPending] = useActionState(
    forgotPasswordAction,
    null,
  );

  const successMessage = state?.ok ? state.value.message : null;
  const error = state && !state.ok ? state.error : null;
  const emailError = error?.fieldErrors?.email?.[0];

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
      {successMessage ? (
        <div
          role="status"
          className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900"
        >
          {successMessage}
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
          htmlFor="forgot-email"
          className="block text-sm font-medium text-slate-800"
        >
          E-mail
        </label>
        <input
          id="forgot-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          aria-invalid={Boolean(emailError)}
          aria-describedby={emailError ? "forgot-email-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {emailError ? (
          <p id="forgot-email-error" className="mt-1 text-xs text-red-700">
            {emailError}
          </p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {isPending ? "Enviando..." : "Enviar instruções"}
      </button>

      <p className="pt-2 text-center text-sm text-slate-600">
        <Link href="/conta/entrar" className="text-teal-700 hover:underline">
          Voltar para entrar
        </Link>
      </p>
    </form>
  );
}
