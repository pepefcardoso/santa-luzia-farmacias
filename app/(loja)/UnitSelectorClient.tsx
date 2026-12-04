"use client";

import type { CartUnitSlug } from "@/modules/orders/dto";
import { useCart } from "./CartProvider";

const VALID_SLUGS = new Set<CartUnitSlug>(["km60", "morrotes"]);

/**
 * 100% client-side unit preference selector (F2-07 AC-12, F3a-03).
 * Never triggers server-side `cookies()`, preserving ISR on all public storefront routes.
 * Switching unit while cart has items prompts confirmation via `CartProvider`.
 */
export function UnitSelectorClient() {
  const { cart, hydrated, requestUnitSwitch } = useCart();

  function handleChange(nextSlug: string) {
    if (!VALID_SLUGS.has(nextSlug as CartUnitSlug)) return;
    requestUnitSwitch(nextSlug as CartUnitSlug);
  }

  return (
    <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-muted">
      <span>Sua unidade:</span>
      <select
        aria-label="Selecionar unidade preferida"
        value={hydrated ? cart.unitSlug : "km60"}
        onChange={(e) => handleChange(e.target.value)}
        className="rounded-lg border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-ink"
      >
        <option value="km60">KM 60 (Rod. Norberto Brunato)</option>
        <option value="morrotes">Morrotes (Rua São João)</option>
      </select>
    </label>
  );
}
