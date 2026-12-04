"use client";

import type { CartUnitSlug } from "@/modules/orders/dto";
import { AddToCartButton } from "./AddToCartButton";
import { useCart } from "./CartProvider";
import type { PublicUnitAvailability } from "./ProductCard";

export function ProductCardActionClient({
  productId,
  productName,
  units,
}: {
  productId: string;
  productName: string;
  units: readonly PublicUnitAvailability[];
}) {
  const { cart } = useCart();
  const activeUnit =
    units.find((u) => u.unitSlug === cart.unitSlug) ?? units[0];

  if (!activeUnit || !activeUnit.checkoutEnabled) {
    return null;
  }

  return (
    <AddToCartButton
      productId={productId}
      productName={productName}
      unitSlug={activeUnit.unitSlug as CartUnitSlug}
      checkoutEnabled={activeUnit.checkoutEnabled}
      temporarilyClosed={activeUnit.temporarilyClosed}
      availability={activeUnit.status}
      compact
    />
  );
}
