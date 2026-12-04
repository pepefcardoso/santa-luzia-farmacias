import { redirect } from "next/navigation";
import { isOk } from "@/lib/result";
import { listQuarantinedProducts } from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { AdminShell } from "../../AdminShell";
import { CatalogSubNav } from "../CatalogSubNav";
import { QuarantineConsole } from "./QuarantineConsole";

export const dynamic = "force-dynamic";

export default async function AdminQuarantinePage() {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fprodutos%2Fquarentena");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  if (!isOk(authorize(actor, "product.approve_quarantine"))) {
    redirect("/admin");
  }

  const [unitState, quarantinedRes] = await Promise.all([
    resolveActiveAdminUnit(actor),
    listQuarantinedProducts(actor),
  ]);

  const items = isOk(quarantinedRes) ? quarantinedRes.value : [];
  const canManageTaxonomy = isOk(authorize(actor, "catalog.manage_taxonomy"));
  const canImport = isOk(authorize(actor, "catalog.import_csv"));

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/produtos"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Quarentena regulatória (ADR-006)
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Itens retidos por sinais de medicamento ou categoria fora da
            allowlist. Apenas farmacêutico ou administrador podem aprovar (vira
            rascunho) ou rejeitar (arquiva).
          </p>
        </div>

        <CatalogSubNav
          currentPath="/admin/produtos/quarentena"
          canManageTaxonomy={canManageTaxonomy}
          canImport={canImport}
          canApproveQuarantine
        />

        <QuarantineConsole items={items} />
      </div>
    </AdminShell>
  );
}
