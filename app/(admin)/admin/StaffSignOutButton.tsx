"use client";

import { useActionState } from "react";
import { staffSignOutAction } from "./actions";

export function StaffSignOutButton({
  variant = "button",
}: {
  variant?: "button" | "link";
}) {
  const [, formAction, isPending] = useActionState(staffSignOutAction, null);

  if (variant === "link") {
    return (
      <form action={formAction} className="border-t border-slate-200 pt-4">
        <button
          type="submit"
          disabled={isPending}
          className="text-sm text-slate-600 hover:text-slate-900 hover:underline disabled:opacity-60"
        >
          {isPending ? "Saindo..." : "Sair"}
        </button>
      </form>
    );
  }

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
