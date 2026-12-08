import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { listAdminCustomers } from "@/modules/orders/queries";
import { AdminShell } from "../AdminShell";
import { AdminCustomersClient } from "./AdminCustomersClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Clientes — Admin | Santa Luzia",
};

export default async function AdminClientesPage() {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fclientes");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const unitState = await resolveActiveAdminUnit(actor);

  const listResult = await listAdminCustomers(actor, {
    unitId: unitState.activeUnitId ?? undefined,
  });

  if (isErr(listResult)) {
    redirect("/admin");
  }

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/clientes"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">Clientes</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Contatos derivados dos pedidos nas unidades autorizadas. Sem
            exportação em massa.
          </p>
        </div>

        <AdminCustomersClient
          initialData={listResult.value}
          activeUnitId={unitState.activeUnitId}
        />
      </div>
    </AdminShell>
  );
}
