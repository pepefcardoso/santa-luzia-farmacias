import { StaffResetPasswordForm } from "./StaffResetPasswordForm";

export default async function AdminRedefinirSenhaPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";

  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">
          Redefinir senha da equipe
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Escolha uma nova senha de pelo menos 12 caracteres.
        </p>
        <StaffResetPasswordForm token={token} />
      </div>
    </main>
  );
}
