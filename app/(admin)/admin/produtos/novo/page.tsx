import Link from "next/link";
import { redirect } from "next/navigation";
import { isOk } from "@/lib/result";
import { listBrands, listCategories } from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { AdminShell } from "../../AdminShell";
import { NewProductForm } from "./NewProductForm";

export const dynamic = "force-dynamic";

export default async function NewProductPage() {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fprodutos%2Fnovo");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  if (!isOk(authorize(actor, "product.edit"))) {
    redirect("/admin");
  }

  const [unitState, categoriesRes, brandsRes] = await Promise.all([
    resolveActiveAdminUnit(actor),
    listCategories(actor),
    listBrands(actor),
  ]);

  const categories = isOk(categoriesRes) ? categoriesRes.value : [];
  const brands = isOk(brandsRes) ? brandsRes.value : [];

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/produtos"
    >
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="font-display text-2xl font-bold text-ink">
            Novo produto
          </h1>
          <Link
            href="/admin/produtos"
            className="text-sm font-semibold text-brand-700 hover:underline"
          >
            ← Voltar para produtos
          </Link>
        </div>

        <NewProductForm categories={categories} brands={brands} />
      </div>
    </AdminShell>
  );
}
