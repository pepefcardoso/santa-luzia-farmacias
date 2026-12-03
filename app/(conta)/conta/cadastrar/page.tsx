import { SignUpForm } from "./SignUpForm";

export default function CadastrarPage() {
  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">Criar conta</h1>
        <p className="mt-1 text-sm text-slate-600">
          Cadastre-se para acompanhar seus pedidos nas Farmácias Santa Luzia.
        </p>
        <SignUpForm />
      </div>
    </main>
  );
}
