"use client";

import Link from "next/link";
import { useActionState } from "react";
import { signInAction } from "../actions";

export function SignInForm({ nextPath }: { nextPath: string }) {
  const [state, formAction, isPending] = useActionState(signInAction, null);

  const error = state && !state.ok ? state.error : null;
  const emailError = error?.fieldErrors?.email?.[0];
  const passwordError = error?.fieldErrors?.password?.[0];

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
      <input type="hidden" name="next" value={nextPath} />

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
          htmlFor="signin-email"
          className="block text-sm font-medium text-slate-800"
        >
          E-mail
        </label>
        <input
          id="signin-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          aria-invalid={Boolean(emailError)}
          aria-describedby={emailError ? "signin-email-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {emailError ? (
          <p id="signin-email-error" className="mt-1 text-xs text-red-700">
            {emailError}
          </p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="signin-password"
          className="block text-sm font-medium text-slate-800"
        >
          Senha
        </label>
        <input
          id="signin-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-invalid={Boolean(passwordError)}
          aria-describedby={passwordError ? "signin-password-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {passwordError ? (
          <p id="signin-password-error" className="mt-1 text-xs text-red-700">
            {passwordError}
          </p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {isPending ? "Entrando..." : "Entrar"}
      </button>

      <div className="flex items-center justify-between pt-2 text-sm">
        <Link
          href="/conta/esqueci-senha"
          className="text-teal-700 hover:underline"
        >
          Esqueci minha senha
        </Link>
        <Link href="/conta/cadastrar" className="text-teal-700 hover:underline">
          Criar conta
        </Link>
      </div>
    </form>
  );
}
