import { redirect } from "next/navigation";
import { getStaffSessionState } from "@/modules/identity/queries";
import { TwoFactorSetupForm } from "./TwoFactorSetupForm";

export const dynamic = "force-dynamic";

export default async function TwoFactorSetupPage() {
  const state = await getStaffSessionState();

  if (state.status === "unauthenticated") {
    redirect("/admin/login");
  }

  if (state.status === "authenticated") {
    redirect("/admin");
  }

  return (
    <main className="mx-auto max-w-lg px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
          Segurança obrigatória
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">
          Configurar autenticação em dois fatores (2FA)
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Olá, {state.user.name}. Ative o 2FA com aplicativo autenticador para
          liberar o acesso ao painel.
        </p>
        <TwoFactorSetupForm />
      </div>
    </main>
  );
}
