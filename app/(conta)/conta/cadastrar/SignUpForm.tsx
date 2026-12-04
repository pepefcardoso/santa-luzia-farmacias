"use client";

import Link from "next/link";
import { useActionState } from "react";
import { signUpAction } from "../actions";

export function SignUpForm() {
  const [state, formAction, isPending] = useActionState(signUpAction, null);

  const successMessage = state?.ok ? state.value.message : null;
  const error = state && !state.ok ? state.error : null;
  const nameError = error?.fieldErrors?.name?.[0];
  const emailError = error?.fieldErrors?.email?.[0];
  const passwordError = error?.fieldErrors?.password?.[0];
  const phoneError = error?.fieldErrors?.phone?.[0];
  const termsError = error?.fieldErrors?.acceptTerms?.[0];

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
          htmlFor="signup-name"
          className="block text-sm font-medium text-slate-800"
        >
          Nome completo
        </label>
        <input
          id="signup-name"
          name="name"
          type="text"
          autoComplete="name"
          required
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? "signup-name-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {nameError ? (
          <p id="signup-name-error" className="mt-1 text-xs text-red-700">
            {nameError}
          </p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="signup-email"
          className="block text-sm font-medium text-slate-800"
        >
          E-mail
        </label>
        <input
          id="signup-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          aria-invalid={Boolean(emailError)}
          aria-describedby={emailError ? "signup-email-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {emailError ? (
          <p id="signup-email-error" className="mt-1 text-xs text-red-700">
            {emailError}
          </p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="signup-password"
          className="block text-sm font-medium text-slate-800"
        >
          Senha (mínimo de 10 caracteres)
        </label>
        <input
          id="signup-password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={10}
          required
          aria-invalid={Boolean(passwordError)}
          aria-describedby={passwordError ? "signup-password-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {passwordError ? (
          <p id="signup-password-error" className="mt-1 text-xs text-red-700">
            {passwordError}
          </p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="signup-phone"
          className="block text-sm font-medium text-slate-800"
        >
          Telefone (opcional)
        </label>
        <input
          id="signup-phone"
          name="phone"
          type="tel"
          autoComplete="tel"
          aria-invalid={Boolean(phoneError)}
          aria-describedby={phoneError ? "signup-phone-error" : undefined}
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
        {phoneError ? (
          <p id="signup-phone-error" className="mt-1 text-xs text-red-700">
            {phoneError}
          </p>
        ) : null}
      </div>

      <div className="space-y-2 pt-1">
        <label className="flex items-start gap-2 text-sm text-slate-800">
          <input
            id="signup-accept-terms"
            name="acceptTerms"
            type="checkbox"
            required
            aria-invalid={Boolean(termsError)}
            aria-describedby={termsError ? "signup-terms-error" : undefined}
            className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700"
          />
          <span>
            Li e aceito os{" "}
            <Link href="/termos" className="text-teal-700 underline">
              Termos de Uso
            </Link>{" "}
            e a{" "}
            <Link href="/privacidade" className="text-teal-700 underline">
              Política de Privacidade
            </Link>
            .
          </span>
        </label>
        {termsError ? (
          <p id="signup-terms-error" className="text-xs text-red-700">
            {termsError}
          </p>
        ) : null}

        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input
            id="signup-marketing-email"
            name="marketingEmail"
            type="checkbox"
            defaultChecked={false}
            className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700"
          />
          <span>
            Desejo receber novidades e ofertas por e-mail (opcional).
          </span>
        </label>
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {isPending ? "Cadastrando..." : "Criar conta"}
      </button>

      <p className="pt-2 text-center text-sm text-slate-600">
        Já tem conta?{" "}
        <Link href="/conta/entrar" className="text-teal-700 hover:underline">
          Entrar
        </Link>
      </p>
    </form>
  );
}
