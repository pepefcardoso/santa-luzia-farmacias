import { z } from "zod";

export const CART_STORAGE_KEY = "sl_cart_v1";
export const CHECKOUT_IDEMPOTENCY_STORAGE_KEY = "sl_checkout_idem_v1";

export const VALID_UNIT_SLUGS = ["km60", "morrotes"] as const;
export type CartUnitSlug = (typeof VALID_UNIT_SLUGS)[number];

export const MAX_CART_LINE_QTY = 999;
export const MAX_CART_DISTINCT_ITEMS = 200;

export const cartItemSchema = z.object({
  productId: z.uuid(),
  qty: z.number().int().min(1).max(MAX_CART_LINE_QTY),
});

export const cartStateSchema = z.object({
  unitSlug: z.enum(VALID_UNIT_SLUGS),
  items: z.array(cartItemSchema).max(MAX_CART_DISTINCT_ITEMS),
});

export type CartItem = z.infer<typeof cartItemSchema>;
export type CartState = z.infer<typeof cartStateSchema>;

export function createEmptyCart(unitSlug: CartUnitSlug = "km60"): CartState {
  return { unitSlug, items: [] };
}

/**
 * Merges duplicate `productId` lines preserving first-seen order and capping each quantity.
 */
export function mergeCartItems(
  items: readonly CartItem[],
  maxQtyByProduct?: ReadonlyMap<string, number>,
): CartItem[] {
  const merged = new Map<string, number>();
  for (const item of items) {
    if (!Number.isInteger(item.qty) || item.qty <= 0) {
      continue;
    }
    const prev = merged.get(item.productId) ?? 0;
    const limit = Math.min(
      MAX_CART_LINE_QTY,
      maxQtyByProduct?.get(item.productId) ?? MAX_CART_LINE_QTY,
    );
    if (limit <= 0) {
      continue;
    }
    merged.set(item.productId, Math.min(prev + item.qty, limit));
  }

  return Array.from(merged.entries()).map(([productId, qty]) => ({
    productId,
    qty,
  }));
}

/**
 * Parses and validates untrusted `localStorage` JSON for `sl_cart_v1` using Zod (F3a-03).
 * Strips any unexpected fields (such as tampered prices), merges duplicate product IDs,
 * and falls back safely to an empty cart on malformed or corrupted payloads.
 */
export function parseCartJson(
  raw: string | null | undefined,
  fallbackUnitSlug: CartUnitSlug = "km60",
): CartState {
  if (!raw || typeof raw !== "string") {
    return createEmptyCart(fallbackUnitSlug);
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return createEmptyCart(fallbackUnitSlug);
  }

  const parsed = cartStateSchema.safeParse(decoded);
  if (!parsed.success) {
    return createEmptyCart(fallbackUnitSlug);
  }

  return {
    unitSlug: parsed.data.unitSlug,
    items: mergeCartItems(parsed.data.items),
  };
}

/**
 * Serializes `CartState` strictly without prices or extra metadata.
 */
export function serializeCart(cart: CartState): string {
  const clean: CartState = {
    unitSlug: cart.unitSlug,
    items: mergeCartItems(cart.items),
  };
  return JSON.stringify(clean);
}

/**
 * Adds a product to the cart. If the cart already contains items for a different unit,
 * returns `requiresUnitSwitchConfirm: true` without mutating the cart until confirmed.
 */
export function addCartItem(
  cart: CartState,
  targetUnitSlug: CartUnitSlug,
  productId: string,
  qty = 1,
  maxQty?: number,
): { next: CartState; requiresUnitSwitchConfirm: boolean } {
  const safeQty = Math.max(1, Math.floor(qty));
  const limit =
    maxQty !== undefined
      ? Math.max(0, Math.min(MAX_CART_LINE_QTY, Math.floor(maxQty)))
      : MAX_CART_LINE_QTY;

  if (limit === 0) {
    return { next: cart, requiresUnitSwitchConfirm: false };
  }

  if (cart.items.length > 0 && cart.unitSlug !== targetUnitSlug) {
    return { next: cart, requiresUnitSwitchConfirm: true };
  }

  const baseItems = cart.items.length === 0 ? [] : cart.items;
  const existingIndex = baseItems.findIndex((i) => i.productId === productId);
  let nextItems: CartItem[];
  if (existingIndex >= 0) {
    nextItems = baseItems.map((item, idx) =>
      idx === existingIndex
        ? { ...item, qty: Math.min(item.qty + safeQty, limit) }
        : item,
    );
  } else {
    nextItems = [...baseItems, { productId, qty: Math.min(safeQty, limit) }];
  }

  return {
    next: {
      unitSlug: targetUnitSlug,
      items: nextItems,
    },
    requiresUnitSwitchConfirm: false,
  };
}

/**
 * Updates quantity for a product in the cart. Quantities <= 0 remove the item.
 */
export function updateCartItemQty(
  cart: CartState,
  productId: string,
  qty: number,
  maxQty?: number,
): CartState {
  const floored = Math.floor(qty);
  if (floored <= 0) {
    return removeCartItem(cart, productId);
  }

  const limit =
    maxQty !== undefined
      ? Math.max(0, Math.min(MAX_CART_LINE_QTY, Math.floor(maxQty)))
      : MAX_CART_LINE_QTY;

  if (limit === 0) {
    return removeCartItem(cart, productId);
  }

  return {
    unitSlug: cart.unitSlug,
    items: cart.items.map((item) =>
      item.productId === productId
        ? { ...item, qty: Math.min(floored, limit) }
        : item,
    ),
  };
}

export function removeCartItem(cart: CartState, productId: string): CartState {
  return {
    unitSlug: cart.unitSlug,
    items: cart.items.filter((item) => item.productId !== productId),
  };
}

/**
 * Switches cart unit and empties existing items (F3a-03).
 */
export function switchCartUnit(
  _cart: CartState,
  nextUnitSlug: CartUnitSlug,
): CartState {
  return createEmptyCart(nextUnitSlug);
}

export function countCartItems(cart: CartState): number {
  return cart.items.reduce((sum, item) => sum + item.qty, 0);
}
