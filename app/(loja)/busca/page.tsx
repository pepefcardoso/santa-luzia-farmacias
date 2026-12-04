import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { INTERNAL_CLIENT_IP_HEADER } from "@/lib/auth-constants";
import { getClientIpFromHeaders, rateLimitIpKey } from "@/lib/client-ip";
import { consume } from "@/lib/rate-limit";
import {
  MAX_SEARCH_QUERY_LENGTH,
  sanitizeSearchQuery,
} from "@/modules/catalog/dto";
import { searchPublicProducts } from "@/modules/catalog/queries";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import { getSetting, listPublicStoreUnits } from "@/modules/settings/queries";
import { ProductCard, type PublicUnitAvailability } from "../ProductCard";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Busca | Santa Luzia Farmácias",
  robots: { index: false, follow: true },
};

const SEARCH_RATE_LIMIT = {
  limit: 60,
  windowSeconds: 60,
} as const;

function firstString(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

export default async function StoreSearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const storeEnabled = await getSetting("store.enabled", { fresh: true });
  if (!storeEnabled) {
    notFound();
  }

  const params = await searchParams;
  const rawQ = firstString(params.q);
  const q = sanitizeSearchQuery(rawQ);

  if (q.length > MAX_SEARCH_QUERY_LENGTH) {
    return (
      <div className="space-y-4 rounded-xl border border-red-200 bg-white p-6">
        <h1 className="font-display text-xl font-bold text-ink">
          Termo de busca muito longo (400)
        </h1>
        <p className="text-sm text-ink-muted">
          Informe no máximo {MAX_SEARCH_QUERY_LENGTH} caracteres na busca.
        </p>
      </div>
    );
  }

  // Only `/busca` reads headers() in app/(loja) to enforce IP rate limiting (F2-07 AC-8, AC-12, AC-15)
  const reqHeaders = await headers();
  const clientIp =
    reqHeaders.get(INTERNAL_CLIENT_IP_HEADER) ??
    getClientIpFromHeaders(reqHeaders);

  const rl = await consume(
    `public_search:${rateLimitIpKey(clientIp)}`,
    SEARCH_RATE_LIMIT,
  );

  if (!rl.allowed) {
    return (
      <div className="space-y-4 rounded-xl border border-amber-200 bg-white p-6">
        <h1 className="font-display text-xl font-bold text-ink">
          Muitas buscas em sequência (429)
        </h1>
        <p className="text-sm text-ink-muted">
          Aguarde alguns segundos antes de realizar uma nova pesquisa.
        </p>
      </div>
    );
  }

  if (q.length === 0) {
    return (
      <div className="space-y-2">
        <h1 className="font-display text-2xl font-bold text-ink">
          Buscar produtos
        </h1>
        <p className="text-sm text-ink-muted">
          Digite o nome de um produto de perfumaria, cosméticos ou higiene na
          barra acima.
        </p>
      </div>
    );
  }

  const [items, units] = await Promise.all([
    searchPublicProducts(q),
    listPublicStoreUnits(),
  ]);

  const productIds = items.map((p) => p.id);
  const availMaps = await Promise.all(
    units.map(async (u) => [u, await getAvailabilityMap(u.id, productIds)] as const),
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink">
          Resultados para &ldquo;{q}&rdquo;
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          {items.length} produto(s) encontrado(s).
        </p>
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-brand-200 bg-white p-8 text-center text-sm text-ink-muted">
          Nenhum produto encontrado para &ldquo;{q}&rdquo;. Tente outro termo.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((item, idx) => {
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
