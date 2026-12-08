import { redirect } from "next/navigation";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { getStaffPushStatus } from "@/modules/notifications/queries";
import { AdminShell } from "../AdminShell";
import { AccountSecurityForms } from "./AccountSecurityForms";

export const dynamic = "force-dynamic";

export default async function AdminContaPage() {
  const state = await getStaffSessionState();

  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fconta");
  }

  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const [unitState, pushStatus] = await Promise.all([
    resolveActiveAdminUnit(actor),
    getStaffPushStatus(actor),
  ]);

  return (
    <AdminShell actor={actor} unitState={unitState} currentPath="/admin/conta">
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Minha conta
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Gerencie sua senha, códigos de recuperação 2FA e sessões ativas.
          </p>
        </div>

        <AccountSecurityForms pushStatus={pushStatus} />
      </div>
    </AdminShell>
  );
}
