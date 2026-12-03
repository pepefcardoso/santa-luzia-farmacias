import { StaffForgotPasswordForm } from "./StaffForgotPasswordForm";

export default function AdminEsqueciSenhaPage() {
  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">
          Recuperar acesso da equipe
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Informe seu e-mail corporativo. O 2FA continuará obrigatório após a
          redefinição.
        </p>
        <StaffForgotPasswordForm />
      </div>
    </main>
  );
}
