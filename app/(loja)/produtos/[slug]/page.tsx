import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, JsonLd, ProductImage } from "@/app/_ui";
import { buildWhatsAppProductUrl } from "@/lib/data";
import { cents, formatBrl, formatCentsAsSchemaDecimal } from "@/lib/money";
import { getBaseUrl } from "@/lib/url";
import { productImageSrc } from "@/modules/catalog/dto";
import { getPublicProductBySlug } from "@/modules/catalog/queries";
import type { AvailabilityStatus } from "@/modules/inventory/dto";
import { getAvailabilityMap } from "@/modules/inventory/queries";
import { getSetting, listPublicStoreUnits } from "@/modules/settings/queries";
import type { CartUnitSlug } from "@/modules/orders/dto";
import { AddToCartButton } from "../../AddToCartButton";

// On-demand ISR (60 s); NO generateStaticParams, NO cookies()/headers() (F2-07 AC-11, AC-12)
export const revalidate = 60;

const AVAILABILITY_LABEL: Record<
  AvailabilityStatus,
  { text: string; tone: "brand" | "warning" | "neutral" }
> = {
  available: { text: "Disponível", tone: "brand" },
  low: { text: "Últimas unidades", tone: "warning" },
  out: { text: "Indisponível", tone: "neutral" },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [storeEnabled, indexingEnabled] = await Promise.all([
    getSetting("store.enabled"),
    getSetting("store.indexingEnabled"),
  ]);
  if (!storeEnabled) {
    return { robots: { index: false, follow: false } };
  }

  const product = await getPublicProductBySlug(slug);
  if (!product) {
    return { robots: { index: false, follow: false } };
  }

  return {
    title: `${product.name} | Santa Luzia Farmácias`,
    description: product.description.slice(0, 160),
    alternates: {
      canonical: `${getBaseUrl()}/produtos/${product.slug}`,
    },
    // FX5: closed pilot keeps product pages out of search results until indexing is enabled
    robots: indexingEnabled
      ? { index: true, follow: true }
      : { index: false, follow: false },
  };
}

export default async function StoreProductDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const storeEnabled = await getSetting("store.enabled");
  if (!storeEnabled) {
    notFound();
  }

  const { slug } = await params;
  const [product, units] = await Promise.all([
    getPublicProductBySlug(slug),
    listPublicStoreUnits(),
  ]);

  if (!product) {
    notFound();
  }

  const unitStatuses = await Promise.all(
    units.map(async (u) => {
      const avail = await getAvailabilityMap(u.id, [product.id]);
      return {
        unitSlug: u.slug,
        unitName: u.name,
        unitShortName: u.shortName,
        temporarilyClosed: u.temporarilyClosed,
        checkoutEnabled: u.checkoutEnabled,
        status: avail[product.id] ?? ("out" as AvailabilityStatus),
      };
    }),
  );

  const anyInStock = unitStatuses.some(
    (u) => !u.temporarilyClosed && u.status !== "out",
  );

  const baseUrl = getBaseUrl();
  const primaryImg = product.images[0];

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
        name: product.categoryName,
        item: `${baseUrl}/produtos/c/${product.categorySlug}`,
      },
      {
        "@type": "ListItem",
        position: 4,
        name: product.name,
        item: `${baseUrl}/produtos/${product.slug}`,
      },
    ],
  };

  const productLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description,
    ...(product.ean ? { gtin: product.ean } : {}),
    ...(product.brandName
      ? { brand: { "@type": "Brand", name: product.brandName } }
      : {}),
    ...(primaryImg
      ? { image: [`${baseUrl}${productImageSrc(primaryImg.storageKey, 1200)}`] }
      : {}),
    offers: {
      "@type": "Offer",
      url: `${baseUrl}/produtos/${product.slug}`,
      priceCurrency: "BRL",
      price: formatCentsAsSchemaDecimal(cents(product.effectivePriceCents)),
      availability: anyInStock
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
    },
  };

  const paragraphs = product.description
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  return (
    <div className="space-y-6">
      <JsonLd data={breadcrumbLd} />
      <JsonLd data={productLd} />

      <nav aria-label="Breadcrumb" className="text-xs text-ink-muted">
        <Link href="/produtos" className="hover:underline">
          Produtos
        </Link>{" "}
        /{" "}
        <Link
          href={`/produtos/c/${product.categorySlug}`}
          className="hover:underline"
        >
          {product.categoryName}
        </Link>{" "}
        / <span className="font-medium text-ink">{product.name}</span>
      </nav>

      <div className="grid gap-8 md:grid-cols-2">
        {/* Images */}
        <div className="space-y-3">
          {primaryImg ? (
            <div className="overflow-hidden rounded-xl border border-brand-200 bg-white">
              <ProductImage
                storageKey={primaryImg.storageKey}
                alt={primaryImg.alt}
                width={primaryImg.width}
                height={primaryImg.height}
                sizes="(max-width: 768px) 100vw, 50vw"
                priority
                className="h-auto w-full object-cover"
              />
            </div>
          ) : (
            <div className="flex aspect-square items-center justify-center rounded-xl border border-brand-200 bg-surface-muted text-sm text-ink-muted">
              Sem imagem
            </div>
          )}

          {product.images.length > 1 && (
            <div className="grid grid-cols-4 gap-2">
              {product.images.slice(1).map((img) => (
                <div
                  key={img.storageKey}
                  className="overflow-hidden rounded-lg border border-brand-100 bg-white"
                >
                  <ProductImage
                    storageKey={img.storageKey}
                    alt={img.alt}
                    width={img.width}
                    height={img.height}
                    sizes="120px"
                    className="aspect-square h-full w-full object-cover"
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Product details & per-unit availability */}
        <div className="space-y-5">
          <div>
            <p className="text-xs font-medium text-ink-muted">
              {product.categoryName}
              {product.brandName ? ` · ${product.brandName}` : ""}
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold text-ink">
              {product.name}
            </h1>
          </div>

          <div className="flex items-baseline gap-3">
            <span className="font-display text-3xl font-bold text-brand-800">
              {formatBrl(cents(product.effectivePriceCents))}
            </span>
            {product.hasActivePromo && (
              <span className="text-base text-ink-muted line-through">
                {formatBrl(cents(product.priceCents))}
              </span>
            )}
          </div>

          <section
            aria-label="Disponibilidade por unidade"
            className="space-y-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm"
          >
            <h2 className="font-display text-sm font-bold text-ink">
              Disponibilidade e consulta por unidade
            </h2>

            <ul className="divide-y divide-brand-100">
              {unitStatuses.map((u) => {
                const badge = AVAILABILITY_LABEL[u.status];
                const waUrl = buildWhatsAppProductUrl(u.unitSlug, product.name);
                return (
                  <li
                    key={u.unitSlug}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="space-y-1">
                      <div className="text-sm font-semibold text-ink">
                        {u.unitName}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {u.temporarilyClosed ? (
                          <Badge tone="danger">
                            Fechada temporariamente
                          </Badge>
                        ) : (
                          <Badge tone={badge.tone}>{badge.text}</Badge>
                        )}
                      </div>
                    </div>

                    <AddToCartButton
                      productId={product.id}
                      productName={product.name}
                      unitSlug={u.unitSlug as CartUnitSlug}
                      checkoutEnabled={u.checkoutEnabled}
                      temporarilyClosed={u.temporarilyClosed}
                      availability={u.status}
                      whatsAppUrl={waUrl}
                    />
                  </li>
                );
              })}
            </ul>
          </section>

          {paragraphs.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-display text-base font-bold text-ink">
                Descrição
              </h2>
              <div className="space-y-2 text-sm leading-relaxed text-ink-muted">
                {paragraphs.map((p, idx) => (
                  <p key={idx}>{p}</p>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
