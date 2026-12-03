import Link from "next/link";
import { redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import { getCustomerActor } from "@/modules/identity/queries";
import {
  listCustomerConsents,
  listCustomerPrivacyRequests,
} from "@/modules/privacy/queries";
import { PrivacyForms } from "./PrivacyForms";

export const dynamic = "force-dynamic";

export default async function ContaPrivacidadePage() {
  const actor = await getCustomerActor();
  if (!actor) {
    redirect("/conta/entrar?next=%2Fconta%2Fprivacidade");
  }

  const [consentsRes, requestsRes] = await Promise.all([
    listCustomerConsents(actor, actor.id),
    listCustomerPrivacyRequests(actor, actor.id),
  ]);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold text-ink">
          Privacidade e LGPD
        </h1>
        <Link href="/conta" className="text-sm text-brand-700 hover:underline">
          Voltar à conta
        </Link>
      </div>

      <PrivacyForms
        consents={isErr(consentsRes) ? [] : consentsRes.value}
        requests={isErr(requestsRes) ? [] : requestsRes.value}
      />
    </main>
  );
}
