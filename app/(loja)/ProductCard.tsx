import Link from "next/link";
import { Badge, ProductImage } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import type { PublicProductCardDto } from "@/modules/catalog/dto";
import type { AvailabilityStatus } from "@/modules/inventory/dto";
import { ProductCardActionClient } from "./ProductCardActionClient";

export interface PublicUnitAvailability {
  unitSlug: string;
  unitShortName: string;
  status: AvailabilityStatus;
  temporarilyClosed: boolean;
  checkoutEnabled?: boolean;
}

const AVAILABILITY_LABEL: Record<
  AvailabilityStatus,
  { text: string; tone: "brand" | "warning" | "neutral" }
> = {
  available: { text: "Disponível", tone: "brand" },
  low: { text: "Últimas unidades", tone: "warning" },
  out: { text: "Indisponível", tone: "neutral" },
};

export function ProductCard({
  product,
  units,
  priority = false,
}: {
  product: PublicProductCardDto;
  units: readonly PublicUnitAvailability[];
  priority?: boolean;
}) {
  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-brand-200 bg-white shadow-sm transition-shadow hover:shadow-md">
      <Link
        href={`/produtos/${product.slug}`}
        className="block aspect-square bg-surface-muted/40 overflow-hidden"
      >
        {product.primaryImage ? (
          <ProductImage
            storageKey={product.primaryImage.storageKey}
            alt={product.primaryImage.alt}
            width={product.primaryImage.width}
            height={product.primaryImage.height}
            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
            priority={priority}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-xs text-ink-muted">
            Sem foto
          </div>
        )}
      </Link>

      <div className="flex flex-1 flex-col justify-between gap-3 p-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-ink-muted">
            {product.categoryName}
            {product.brandName ? ` · ${product.brandName}` : ""}
          </p>
          <h2 className="font-display text-sm font-bold leading-snug text-ink">
            <Link
              href={`/produtos/${product.slug}`}
              className="hover:text-brand-700 hover:underline"
            >
              {product.name}
            </Link>
          </h2>
        </div>

        <div className="space-y-2">
          <div className="flex items-baseline gap-2">
            <span className="font-display text-lg font-bold text-brand-800">
              {formatBrl(cents(product.effectivePriceCents))}
            </span>
            {product.hasActivePromo && (
              <span className="text-xs text-ink-muted line-through">
                {formatBrl(cents(product.priceCents))}
              </span>
            )}
          </div>

          <ul className="space-y-1" aria-label="Disponibilidade por unidade">
            {units.map((u) => {
              const badge = AVAILABILITY_LABEL[u.status];
              return (
                <li
                  key={u.unitSlug}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <span className="text-ink-muted">{u.unitShortName}</span>
                  <Badge tone={badge.tone}>
                    {u.temporarilyClosed ? "Unidade fechada" : badge.text}
                  </Badge>
                </li>
              );
            })}
          </ul>

          <ProductCardActionClient
            productId={product.id}
            productName={product.name}
            units={units}
          />
        </div>
      </div>
    </article>
  );
}
