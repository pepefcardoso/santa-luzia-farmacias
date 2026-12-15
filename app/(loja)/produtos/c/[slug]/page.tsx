import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { JsonLd } from "@/app/_ui";
import { getBaseUrl } from "@/lib/url";
import { normalizePublicListingParams } from "@/modules/catalog/dto";
import {
  getPublicCategoryBySlug,
  listPublicProducts,
} from "@/modules/catalog/queries";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import { getSetting, listPublicStoreUnits } from "@/modules/settings/queries";
import { ProductCard, type PublicUnitAvailability } from "../../../ProductCard";

// Category listing reads searchParams (dynamic); caching lives in tagged queries (`catalog`, `availability:<unitId>`)
export const dynamic = "force-dynamic";

function firstString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const { slug } = await params;
  const sp = await searchParams;
  const storeEnabled = await getSetting("store.enabled", { fresh: true });
  if (!storeEnabled) {
    return { robots: { index: false, follow: false } };
  }
  const indexingEnabled = await getSetting("store.indexingEnabled", {
    fresh: true,
  });

  const cat = await getPublicCategoryBySlug(slug);
  if (!cat) {
    return { robots: { index: false, follow: false } };
  }

  const list = await listPublicProducts({ categorySlug: slug, page: 1 });
  const hasFiltersOrSort = Boolean(
    firstString(sp.ordem) ||
      (Number(firstString(sp.pagina) ?? "1") || 1) > 1,
  );
  const shouldIndex =
    indexingEnabled && list.total > 0 && !hasFiltersOrSort;

  return {
    title: `${cat.name} | Santa Luzia Farmácias`,
    description: `Produtos da categoria ${cat.name} disponíveis nas Farmácias Santa Luzia em Tubarão-SC.`,
    alternates: {
      canonical: `${getBaseUrl()}/produtos/c/${cat.slug}`,
    },
    robots: shouldIndex
      ? { index: true, follow: true }
      : { index: false, follow: true },
  };
}

export default async function StoreCategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const storeEnabled = await getSetting("store.enabled", { fresh: true });
  if (!storeEnabled) {
    notFound();
  }

  const { slug } = await params;
  const cat = await getPublicCategoryBySlug(slug);
  if (!cat) {
    notFound();
  }

  const sp = await searchParams;
  const normalized = normalizePublicListingParams({
    rawPage: firstString(sp.pagina),
    rawSort: firstString(sp.ordem),
    validCategorySlugs: new Set([slug]),
    validBrandSlugs: new Set(),
  });
  if (!normalized.valid) {
    notFound();
  }
  const { sort, page } = normalized;

  const [list, units] = await Promise.all([
    listPublicProducts({ categorySlug: slug, sort, page }),
    listPublicStoreUnits(),
  ]);

  const productIds = list.items.map((p) => p.id);
  const availMaps = await Promise.all(
    units.map(async (u) => [u, await getAvailabilityMap(u.id, productIds)] as const),
  );

  const baseUrl = getBaseUrl();
  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Início", item: baseUrl },
      {
        "@type": "ListItem",
        position: 2,
        name: "Produtos",
        item: `${baseUrl}/produtos`,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: cat.name,
        item: `${baseUrl}/produtos/c/${cat.slug}`,
      },
    ],
  };

  return (
    <div className="space-y-6">
      <JsonLd data={breadcrumbLd} />

      <nav aria-label="Breadcrumb" className="text-xs text-ink-muted">
        <Link href="/produtos" className="hover:underline">
          Produtos
        </Link>{" "}
        / <span className="text-ink font-medium">{cat.name}</span>
      </nav>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold text-ink">{cat.name}</h1>

        <form method="GET" className="flex items-center gap-2">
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
            className="rounded-lg bg-brand-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-brand-800"
          >
            Ordenar
          </button>
        </form>
      </div>

      {list.items.length === 0 ? (
        <div className="rounded-xl border border-brand-200 bg-white p-8 text-center text-sm text-ink-muted">
          Nenhum produto publicado nesta categoria no momento.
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
    </div>
  );
}
