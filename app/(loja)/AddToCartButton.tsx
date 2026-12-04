"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/app/_ui";
import type { AvailabilityStatus } from "@/modules/inventory/dto";
import type { CartUnitSlug } from "@/modules/orders/dto";
import { useCart } from "./CartProvider";

export function AddToCartButton({
  productId,
  productName,
  unitSlug,
  checkoutEnabled,
  temporarilyClosed,
  availability,
  whatsAppUrl,
  compact = false,
}: {
  productId: string;
  productName: string;
  unitSlug: CartUnitSlug;
  checkoutEnabled: boolean;
  temporarilyClosed: boolean;
  availability: AvailabilityStatus;
  whatsAppUrl?: string | null;
  compact?: boolean;
}) {
  const { addItem } = useCart();
  const [justAdded, setJustAdded] = useState(false);

  if (!checkoutEnabled) {
    if (!whatsAppUrl) return null;
    return (
      <a
        href={whatsAppUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center justify-center rounded-lg bg-brand-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
      >
        Consultar no WhatsApp
      </a>
    );
  }

  const disabled = temporarilyClosed || availability === "out";

  function handleAdd() {
    if (disabled) return;
    const added = addItem(unitSlug, productId, 1);
    if (added) {
      setJustAdded(true);
      window.setTimeout(() => setJustAdded(false), 2500);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="primary"
        size="sm"
        disabled={disabled}
        onClick={handleAdd}
        aria-label={`Adicionar ${productName} ao carrinho`}
        className={compact ? "w-full" : undefined}
      >
        {disabled
          ? "Indisponível"
          : justAdded
            ? "Adicionado!"
            : "Adicionar ao carrinho"}
      </Button>
      {justAdded && !compact && (
        <Link
          href="/carrinho"
          className="text-xs font-semibold text-brand-700 hover:underline"
        >
          Ver carrinho
        </Link>
      )}
    </div>
  );
}
