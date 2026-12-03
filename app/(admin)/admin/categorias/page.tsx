import { redirect } from "next/navigation";
import { isOk } from "@/lib/result";
import { listCategories } from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { AdminShell } from "../AdminShell";
import { CatalogSubNav } from "../produtos/CatalogSubNav";
import { CategoriesConsole } from "./CategoriesConsole";

export const dynamic = "force-dynamic";

export default async function AdminCategoriesPage() {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fcategorias");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  if (!isOk(authorize(actor, "catalog.manage_taxonomy"))) {
    redirect("/admin");
  }

  const [unitState, categoriesRes] = await Promise.all([
    resolveActiveAdminUnit(actor),
    listCategories(actor),
  ]);

  const categories = isOk(categoriesRes) ? categoriesRes.value : [];
  const canConfigureSellable = isOk(
    authorize(actor, "category.configure_sellable"),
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
            Catálogo — Categorias
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Hierarquia em até 2 níveis. Apenas administradores podem marcar
            categorias como vendáveis ou com revisão obrigatória (ADR-006).
          </p>
        </div>

        <CatalogSubNav currentPath="/admin/categorias" canManageTaxonomy />

        <CategoriesConsole
          categories={categories}
          canConfigureSellable={canConfigureSellable}
        />
      </div>
    </AdminShell>
  );
}
