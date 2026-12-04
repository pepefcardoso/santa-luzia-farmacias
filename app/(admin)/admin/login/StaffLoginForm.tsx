"use client";

import Link from "next/link";
import { useActionState } from "react";
import { staffSignInAction } from "../actions";

export function StaffLoginForm() {
  const [state, formAction, isPending] = useActionState(
    staffSignInAction,
    null,
  );
  const error = state && !state.ok ? state.error : null;

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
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
          htmlFor="staff-login-email"
          className="block text-sm font-medium text-slate-800"
        >
          E-mail corporativo
        </label>
        <input
          id="staff-login-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
      </div>

      <div>
        <label
          htmlFor="staff-login-password"
          className="block text-sm font-medium text-slate-800"
        >
          Senha
        </label>
        <input
          id="staff-login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
        />
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {isPending ? "Verificando..." : "Entrar"}
      </button>

      <p className="pt-2 text-center text-sm">
        <Link
          href="/admin/esqueci-senha"
          className="text-teal-700 hover:underline"
        >
          Esqueci minha senha
        </Link>
      </p>
    </form>
  );
}
