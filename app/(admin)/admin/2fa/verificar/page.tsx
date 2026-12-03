import { TwoFactorVerifyForm } from "./TwoFactorVerifyForm";

export const dynamic = "force-dynamic";

export default function TwoFactorVerifyPage() {
  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
          Verificação em dois fatores
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">
          Confirmar identidade
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Informe o código do seu aplicativo autenticador ou um código de
          recuperação.
        </p>
        <TwoFactorVerifyForm />
      </div>
    </main>
  );
}
