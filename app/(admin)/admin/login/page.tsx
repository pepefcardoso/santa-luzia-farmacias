import { StaffLoginForm } from "./StaffLoginForm";

export default function AdminLoginPage() {
  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
          Área da equipe
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">
          Entrar no painel
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Acesso restrito a colaboradores convidados com 2FA obrigatório.
        </p>
        <StaffLoginForm />
      </div>
    </main>
  );
}
