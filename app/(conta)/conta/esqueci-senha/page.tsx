import { ForgotPasswordForm } from "./ForgotPasswordForm";

export default function EsqueciSenhaPage() {
  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">
          Esqueci minha senha
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Informe seu e-mail para receber o link de redefinição de senha.
        </p>
        <ForgotPasswordForm />
      </div>
    </main>
  );
}
