import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getBaseUrl } from "@/lib/url";
import {
  normalizePublicListingParams,
} from "@/modules/catalog/dto";
import {
  listPublicBrands,
  listPublicCategories,
  listPublicProducts,
} from "@/modules/catalog/queries";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import { getSetting, listPublicStoreUnits } from "@/modules/settings/queries";
import { ProductCard, type PublicUnitAvailability } from "../ProductCard";

// Listing reads searchParams (dynamic); caching lives in tagged queries (`catalog`, `availability:<unitId>`)
export const dynamic = "force-dynamic";

function firstString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const params = await searchParams;
  const indexingEnabled = await getSetting("store.indexingEnabled", {
    fresh: true,
  });
  const hasFiltersOrSort = Boolean(
    firstString(params.categoria) ||
      firstString(params.marca) ||
      firstString(params.ordem) ||
      (Number(firstString(params.pagina) ?? "1") || 1) > 1,
  );

  return {
    title: "Produtos — Perfumaria, Cosméticos e Higiene | Santa Luzia Farmácias",
    description:
      "Confira perfumaria, cosméticos, higiene pessoal e fraldas disponíveis nas unidades KM 60 e Morrotes em Tubarão-SC.",
    alternates: {
      canonical: `${getBaseUrl()}/produtos`,
    },
    robots:
      hasFiltersOrSort || !indexingEnabled
        ? { index: false, follow: true }
        : { index: true, follow: true },
  };
}

export default async function StoreProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const storeEnabled = await getSetting("store.enabled", { fresh: true });
  if (!storeEnabled) {
    notFound();
  }

  const params = await searchParams;
  const [categories, brands, units] = await Promise.all([
    listPublicCategories(),
    listPublicBrands(),
    listPublicStoreUnits(),
  ]);

  const normalized = normalizePublicListingParams({
    rawPage: firstString(params.pagina),
    rawSort: firstString(params.ordem),
    rawCategory: firstString(params.categoria),
    rawBrand: firstString(params.marca),
    validCategorySlugs: new Set(categories.map((c) => c.slug)),
    validBrandSlugs: new Set(brands.map((b) => b.slug)),
  });

  if (!normalized.valid) {
    notFound();
  }

  const { categorySlug, brandSlug, sort, page } = normalized;
  const list = await listPublicProducts({ categorySlug, brandSlug, sort, page });

  const productIds = list.items.map((p) => p.id);
  const availMaps = await Promise.all(
    units.map(async (u) => [u, await getAvailabilityMap(u.id, productIds)] as const),
  );

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-bold text-ink">Produtos</h1>
        <p className="text-sm text-ink-muted">
          Perfumaria, cosméticos, higiene pessoal e fraldas para retirada ou
          consulta em Tubarão-SC.
        </p>
      </div>

      {/* Category shortcuts */}
      {categories.length > 0 && (
        <nav
          aria-label="Categorias"
          className="flex flex-wrap gap-2"
        >
          <Link
            href="/produtos"
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
              !categorySlug
                ? "border-brand-700 bg-brand-700 text-white"
                : "border-brand-200 bg-white text-ink hover:bg-brand-50"
            }`}
          >
            Todas
          </Link>
          {categories
            .filter((c) => c.parentId === null)
            .map((c) => (
              <Link
                key={c.id}
                href={`/produtos/c/${c.slug}`}
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                  categorySlug === c.slug
                    ? "border-brand-700 bg-brand-700 text-white"
                    : "border-brand-200 bg-white text-ink hover:bg-brand-50"
                }`}
              >
                {c.name}
              </Link>
            ))}
        </nav>
      )}

      {/* Filter & sort bar */}
      <form
        method="GET"
        action="/produtos"
        className="flex flex-wrap items-center gap-3 rounded-xl border border-brand-200 bg-white p-3 shadow-sm"
      >
        <select
          name="categoria"
          aria-label="Filtrar por categoria"
          defaultValue={categorySlug ?? ""}
          className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-sm text-ink"
        >
          <option value="">Todas as categorias</option>
          {categories.map((c) => (
            <option key={c.id} value={c.slug}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          name="marca"
          aria-label="Filtrar por marca"
          defaultValue={brandSlug ?? ""}
          className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-sm text-ink"
        >
          <option value="">Todas as marcas</option>
          {brands.map((b) => (
            <option key={b.id} value={b.slug}>
              {b.name}
            </option>
          ))}
        </select>

        <select
          name="ordem"
          aria-label="Ordenar produtos"
          defaultValue={sort}
          className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 text-sm text-ink"
        >
          <option value="name_asc">Nome (A–Z)</option>
          <option value="price_asc">Menor preço</option>
          <option value="price_desc">Maior preço</option>
        </select>

        <button
          type="submit"
          className="rounded-lg bg-brand-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-brand-800"
        >
          Aplicar
        </button>
      </form>

      {list.items.length === 0 ? (
        <div className="rounded-xl border border-brand-200 bg-white p-8 text-center text-sm text-ink-muted">
          Nenhum produto encontrado com os filtros selecionados.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {list.items.map((item, idx) => {
            const unitAvail: PublicUnitAvailability[] = availMaps.map(
              ([u, map]) => ({
                unitSlug: u.slug,
                unitShortName: u.shortName,
                status: map[item.id] ?? "out",
                temporarilyClosed: u.temporarilyClosed,
                checkoutEnabled: u.checkoutEnabled,
              }),
            );
            return (
              <ProductCard
                key={item.id}
                product={item}
                units={unitAvail}
                priority={idx === 0}
              />
            );
          })}
        </div>
      )}

      {list.totalPages > 1 && (
        <nav
          aria-label="Paginação"
          className="flex items-center justify-between text-sm text-ink-muted"
        >
          <span>
            Página {list.page} de {list.totalPages} ({list.total} produtos)
          </span>
          <div className="flex gap-2">
            {list.page > 1 && (
              <Link
                href={`/produtos?pagina=${list.page - 1}${categorySlug ? `&categoria=${encodeURIComponent(categorySlug)}` : ""}${brandSlug ? `&marca=${encodeURIComponent(brandSlug)}` : ""}${sort !== "name_asc" ? `&ordem=${sort}` : ""}`}
                className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 font-semibold text-ink hover:bg-brand-50"
              >
                Anterior
              </Link>
            )}
            {list.page < list.totalPages && (
              <Link
                href={`/produtos?pagina=${list.page + 1}${categorySlug ? `&categoria=${encodeURIComponent(categorySlug)}` : ""}${brandSlug ? `&marca=${encodeURIComponent(brandSlug)}` : ""}${sort !== "name_asc" ? `&ordem=${sort}` : ""}`}
                className="rounded-lg border border-brand-200 bg-white px-3 py-1.5 font-semibold text-ink hover:bg-brand-50"
              >
                Próxima
              </Link>
            )}
          </div>
        </nav>
      )}
    </div>
  );
}
