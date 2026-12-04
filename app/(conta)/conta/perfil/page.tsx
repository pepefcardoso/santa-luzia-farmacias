import Link from "next/link";
import { redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import {
  getCustomerActor,
  getCustomerProfile,
  listCustomerSessions,
} from "@/modules/identity/queries";
import { ProfileForms } from "./ProfileForms";

export const dynamic = "force-dynamic";

export default async function ContaPerfilPage() {
  const actor = await getCustomerActor();
  if (!actor) {
    redirect("/conta/entrar?next=%2Fconta%2Fperfil");
  }

  const [profileRes, sessionsRes] = await Promise.all([
    getCustomerProfile(actor, actor.id),
    listCustomerSessions(actor),
  ]);

  if (isErr(profileRes)) {
    redirect("/conta");
  }

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold text-ink">
          Perfil e sessões
        </h1>
        <Link href="/conta" className="text-sm text-brand-700 hover:underline">
          Voltar à conta
        </Link>
      </div>

      <ProfileForms
        profile={profileRes.value}
        sessions={isErr(sessionsRes) ? [] : sessionsRes.value}
      />
    </main>
  );
}
