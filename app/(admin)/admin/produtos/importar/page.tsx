import { redirect } from "next/navigation";
import { isOk } from "@/lib/result";
import { listCategories, listImportBatches } from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { getSetting } from "@/modules/settings/queries";
import { AdminShell } from "../../AdminShell";
import { CatalogSubNav } from "../CatalogSubNav";
import { ImportWizard } from "./ImportWizard";

export const dynamic = "force-dynamic";

export default async function AdminImportCatalogPage() {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fprodutos%2Fimportar");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  if (!isOk(authorize(actor, "catalog.import_csv"))) {
    redirect("/admin");
  }

  const [unitState, categoriesRes, batchesRes, savedMapping] =
    await Promise.all([
      resolveActiveAdminUnit(actor),
      listCategories(actor),
      listImportBatches(actor),
      getSetting("catalog.importMapping"),
    ]);

  const categories = isOk(categoriesRes) ? categoriesRes.value : [];
  const batches = isOk(batchesRes) ? batchesRes.value : [];
  const stockAuthorizedUnits = unitState.units.filter((u) =>
    isOk(authorize(actor, "stock.edit", { unitId: u.id })),
  );
  const canManageTaxonomy = isOk(authorize(actor, "catalog.manage_taxonomy"));
  const canApproveQuarantine = isOk(
    authorize(actor, "product.approve_quarantine"),
  );

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/produtos"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Importar catálogo (CSV)
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Envie um CSV (≤ 5 MB, ≤ 20.000 linhas). Nunca inclua dados pessoais
            no arquivo. Itens com sinais de medicamento vão automaticamente para
            quarentena (ADR-006).
          </p>
        </div>

        <CatalogSubNav
          currentPath="/admin/produtos/importar"
          canManageTaxonomy={canManageTaxonomy}
          canImport
          canApproveQuarantine={canApproveQuarantine}
        />

        <ImportWizard
          categories={categories}
          authorizedUnits={stockAuthorizedUnits}
          savedMapping={savedMapping}
          recentBatches={batches}
        />
      </div>
    </AdminShell>
  );
}
