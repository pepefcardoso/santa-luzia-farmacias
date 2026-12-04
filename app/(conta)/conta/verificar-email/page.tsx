import Link from "next/link";
import { isOk } from "@/lib/result";
import { verifyCustomerEmail } from "@/modules/identity/commands";

export const dynamic = "force-dynamic";

export default async function VerificarEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";

  const result = token ? await verifyCustomerEmail({ token }) : null;
  const verified = result !== null && isOk(result);
  const message = result
    ? isOk(result)
      ? result.value.message
      : result.error.message
    : "Link de verificação inválido ou incompleto.";

  return (
    <main className="mx-auto max-w-md px-4 py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">
          Verificação de e-mail
        </h1>

        <div
          role={verified ? "status" : "alert"}
          className={
            verified
              ? "mt-4 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900"
              : "mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          }
        >
          {message}
        </div>

        <div className="mt-6">
          <Link
            href="/conta/entrar"
            className="inline-flex items-center justify-center rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
          >
            Ir para entrar
          </Link>
        </div>
      </div>
    </main>
  );
}
