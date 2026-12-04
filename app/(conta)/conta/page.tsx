import Link from "next/link";
import { redirect } from "next/navigation";
import { getCustomerActor } from "@/modules/identity/queries";
import { CustomerSignOutButton } from "./CustomerSignOutButton";

export const dynamic = "force-dynamic";

export default async function ContaPage() {
  const actor = await getCustomerActor();
  if (!actor) {
    redirect("/conta/entrar?next=%2Fconta");
  }

  return (
    <main className="mx-auto max-w-2xl px-4 py-12">
      <div className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
        <h1 className="font-display text-2xl font-bold text-ink">
          Olá, {actor.name}
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Gerencie seus dados, endereços e preferências de privacidade nas
          Farmácias Santa Luzia.
        </p>

        <nav
          aria-label="Menu da conta"
          className="mt-6 grid gap-3 sm:grid-cols-3"
        >
          <Link
            href="/conta/perfil"
            className="rounded-xl border border-brand-200 bg-surface p-4 text-sm font-semibold text-ink hover:bg-brand-50"
          >
            Perfil e sessões
          </Link>
          <Link
            href="/conta/enderecos"
            className="rounded-xl border border-brand-200 bg-surface p-4 text-sm font-semibold text-ink hover:bg-brand-50"
          >
            Endereços
          </Link>
          <Link
            href="/conta/privacidade"
            className="rounded-xl border border-brand-200 bg-surface p-4 text-sm font-semibold text-ink hover:bg-brand-50"
          >
            Privacidade e LGPD
          </Link>
        </nav>

        <CustomerSignOutButton />
      </div>
    </main>
  );
}
