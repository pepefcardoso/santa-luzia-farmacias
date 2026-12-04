import { sanitizeNextPath } from "@/lib/auth-constants";
import { SignInForm } from "./SignInForm";

export default async function EntrarPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const nextPath = sanitizeNextPath(params.next, "/conta");

  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">Entrar</h1>
        <p className="mt-1 text-sm text-slate-600">
          Acesse sua conta nas Farmácias Santa Luzia.
        </p>
        <SignInForm nextPath={nextPath} />
      </div>
    </main>
  );
}
