import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isOk } from "@/lib/result";
import type { ProductStatus } from "@/modules/catalog/dto";
import {
  listBrands,
  listCategories,
  listProducts,
} from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { AdminShell } from "../AdminShell";
import { CatalogSubNav } from "./CatalogSubNav";

export const dynamic = "force-dynamic";

const STATUS_BADGES: Record<
  ProductStatus,
  { label: string; tone: "brand" | "neutral" | "warning" | "danger" }
> = {
  published: { label: "Publicado", tone: "brand" },
  draft: { label: "Rascunho", tone: "neutral" },
  quarantined: { label: "Quarentena", tone: "warning" },
  archived: { label: "Arquivado", tone: "danger" },
};

function firstString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AdminProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fprodutos");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  if (isOk(authorize(actor, "product.edit")) === false) {
    redirect("/admin");
  }

  const params = await searchParams;
  const query = firstString(params.q)?.trim() || undefined;
  const rawStatus = firstString(params.status);
  const status =
    rawStatus === "draft" ||
    rawStatus === "published" ||
    rawStatus === "archived" ||
    rawStatus === "quarantined" ||
    rawStatus === "all"
      ? rawStatus
      : undefined;
  const categoryId = firstString(params.categoryId) || undefined;
  const brandId = firstString(params.brandId) || undefined;
  const page = Number(firstString(params.page) ?? "1") || 1;

  const [unitState, productsRes, categoriesRes, brandsRes] = await Promise.all([
    resolveActiveAdminUnit(actor),
    listProducts(actor, {
      query,
      status,
      categoryId,
      brandId,
      page,
      pageSize: 20,
    }),
    listCategories(actor),
    listBrands(actor),
  ]);

  const productList = isOk(productsRes)
    ? productsRes.value
    : { items: [], total: 0, page: 1, pageSize: 20, totalPages: 1 };
  const categories = isOk(categoriesRes) ? categoriesRes.value : [];
  const brands = isOk(brandsRes) ? brandsRes.value : [];
  const canManageTaxonomy = isOk(authorize(actor, "catalog.manage_taxonomy"));
  const canImport = isOk(authorize(actor, "catalog.import_csv"));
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
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-ink">
              Catálogo — Produtos
            </h1>
            <p className="mt-1 text-sm text-ink-muted">
              Apenas perfumaria, cosméticos, higiene e fraldas podem ser
              publicados (ADR-006).
            </p>
          </div>
          <Link
            href="/admin/produtos/novo"
            className="inline-flex items-center rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800"
          >
            + Novo produto
          </Link>
        </div>

        <CatalogSubNav
          currentPath="/admin/produtos"
          canManageTaxonomy={canManageTaxonomy}
          canImport={canImport}
          canApproveQuarantine={canApproveQuarantine}
        />

        <form
          method="GET"
          className="grid gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-5"
        >
          <input
            type="search"
            name="q"
            defaultValue={query ?? ""}
            placeholder="Buscar nome, EAN, SKU ou código Trier..."
            className="rounded-lg border border-brand-200 px-3 py-2 text-sm text-ink lg:col-span-2"
          />

          <select
            name="status"
            defaultValue={status ?? ""}
            className="rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
          >
            <option value="">Ativos (sem arquivados)</option>
            <option value="published">Publicados</option>
            <option value="draft">Rascunhos</option>
            <option value="quarantined">Quarentena</option>
            <option value="archived">Arquivados</option>
            <option value="all">Todos</option>
          </select>

          <select
            name="categoryId"
            defaultValue={categoryId ?? ""}
            className="rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
          >
            <option value="">Todas as categorias</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <div className="flex gap-2">
            <select
              name="brandId"
              defaultValue={brandId ?? ""}
              className="w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
            >
              <option value="">Todas as marcas</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="rounded-lg bg-brand-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-brand-800"
            >
              Filtrar
            </button>
          </div>
        </form>

        <div className="overflow-x-auto rounded-xl border border-brand-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-brand-100 text-left text-sm">
            <thead className="bg-surface-muted/50 text-xs uppercase text-ink-muted">
              <tr>
                <th className="px-4 py-3">Produto</th>
                <th className="px-4 py-3">Categoria</th>
                <th className="px-4 py-3">Marca</th>
                <th className="px-4 py-3">Preço</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-brand-100">
              {productList.items.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center text-ink-muted"
                  >
                    Nenhum produto encontrado com os filtros informados.
                  </td>
                </tr>
              ) : (
                productList.items.map((item) => {
                  const badge = STATUS_BADGES[item.status];
                  return (
                    <tr key={item.id} className="hover:bg-brand-50/40">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-ink">
                          {item.name}
                        </div>
                        <div className="text-xs text-ink-muted">
                          {item.slug}
                          {item.ean ? ` · EAN ${item.ean}` : ""}
                          {item.sku ? ` · SKU ${item.sku}` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-ink-muted">
                        {item.categoryName}
                      </td>
                      <td className="px-4 py-3 text-ink-muted">
                        {item.brandName ?? "—"}
                      </td>
                      <td className="px-4 py-3 font-medium text-ink">
                        {item.promoPriceCents !== null ? (
                          <span>
                            <span className="text-brand-700">
                              {formatBrl(cents(item.promoPriceCents))}
                            </span>{" "}
                            <span className="text-xs text-ink-muted line-through">
                              {formatBrl(cents(item.priceCents))}
                            </span>
                          </span>
                        ) : (
                          formatBrl(cents(item.priceCents))
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/admin/produtos/${item.id}`}
                          className="font-semibold text-brand-700 hover:underline"
                        >
                          Editar
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {productList.totalPages > 1 && (
          <div className="flex items-center justify-between text-sm text-ink-muted">
            <span>
              Página {productList.page} de {productList.totalPages} (
              {productList.total} produtos)
            </span>
            <div className="flex gap-2">
              {productList.page > 1 && (
                <Link
                  href={`/admin/produtos?page=${productList.page - 1}${query ? `&q=${encodeURIComponent(query)}` : ""}${status ? `&status=${status}` : ""}${categoryId ? `&categoryId=${categoryId}` : ""}${brandId ? `&brandId=${brandId}` : ""}`}
                  className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 font-semibold text-ink hover:bg-brand-50"
                >
                  Anterior
                </Link>
              )}
              {productList.page < productList.totalPages && (
                <Link
                  href={`/admin/produtos?page=${productList.page + 1}${query ? `&q=${encodeURIComponent(query)}` : ""}${status ? `&status=${status}` : ""}${categoryId ? `&categoryId=${categoryId}` : ""}${brandId ? `&brandId=${brandId}` : ""}`}
                  className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 font-semibold text-ink hover:bg-brand-50"
                >
                  Próxima
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
    </AdminShell>
  );
}
