"use client";

import { useActionState } from "react";
import { signOutAction } from "./actions";

export function CustomerSignOutButton() {
  const [, formAction, isPending] = useActionState(signOutAction, null);

  return (
    <form action={formAction} className="mt-6">
      <button
        type="submit"
        disabled={isPending}
        className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
      >
        {isPending ? "Saindo..." : "Sair"}
      </button>
    </form>
  );
}
