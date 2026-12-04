import { redirect } from "next/navigation";
import { isOk } from "@/lib/result";
import { listBrands } from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { AdminShell } from "../AdminShell";
import { CatalogSubNav } from "../produtos/CatalogSubNav";
import { BrandsConsole } from "./BrandsConsole";

export const dynamic = "force-dynamic";

export default async function AdminBrandsPage() {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fmarcas");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  if (!isOk(authorize(actor, "catalog.manage_taxonomy"))) {
    redirect("/admin");
  }

  const [unitState, brandsRes] = await Promise.all([
    resolveActiveAdminUnit(actor),
    listBrands(actor),
  ]);

  const brands = isOk(brandsRes) ? brandsRes.value : [];

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/produtos"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Catálogo — Marcas
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Cadastro de marcas para organização e filtro do catálogo.
          </p>
        </div>

        <CatalogSubNav currentPath="/admin/marcas" canManageTaxonomy />

        <BrandsConsole brands={brands} />
      </div>
    </AdminShell>
  );
}
