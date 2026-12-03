import { AcceptInviteForm } from "./AcceptInviteForm";

export const dynamic = "force-dynamic";

export default async function StaffConvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
          Convite da equipe
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">
          Ativar sua conta
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Defina seu nome e uma senha forte. Na etapa seguinte, você configurará
          a autenticação em dois fatores (2FA).
        </p>
        <AcceptInviteForm token={decodeURIComponent(token)} />
      </div>
    </main>
  );
}
