import Link from "next/link";
import { redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import {
  getCustomerActor,
  listCustomerAddresses,
} from "@/modules/identity/queries";
import { AddressesManager } from "./AddressesManager";

export const dynamic = "force-dynamic";

export default async function ContaEnderecosPage() {
  const actor = await getCustomerActor();
  if (!actor) {
    redirect("/conta/entrar?next=%2Fconta%2Fenderecos");
  }

  const res = await listCustomerAddresses(actor, actor.id);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold text-ink">
          Meus endereços
        </h1>
        <Link href="/conta" className="text-sm text-brand-700 hover:underline">
          Voltar à conta
        </Link>
      </div>

      <AddressesManager addresses={isErr(res) ? [] : res.value} />
    </main>
  );
}
