import { redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import {
  getStaffSessionState,
  listStaffTeam,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { AdminShell } from "../AdminShell";
import { TeamManager } from "./TeamManager";

export const dynamic = "force-dynamic";

export default async function AdminEquipePage() {
  const state = await getStaffSessionState();

  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fequipe");
  }

  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const teamResult = await listStaffTeam(actor);

  if (isErr(teamResult)) {
    redirect("/admin");
  }

  const unitState = await resolveActiveAdminUnit(actor);

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/equipe"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Gestão de equipe
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Convide colaboradores, gerencie papéis e unidades ou revogue sessões
            ativas.
          </p>
        </div>

        <TeamManager
          currentUserId={actor.id}
          team={teamResult.value}
          units={unitState.units}
        />
      </div>
    </AdminShell>
  );
}
