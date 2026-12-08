"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Button, Dialog } from "@/app/_ui";
import {
  addCartItem,
  CART_STORAGE_KEY,
  countCartItems,
  createEmptyCart,
  parseCartJson,
  removeCartItem,
  serializeCart,
  switchCartUnit,
  updateCartItemQty,
  type CartState,
  type CartUnitSlug,
} from "@/modules/orders/dto";

const UNIT_COOKIE_NAME = "sl_unit";
const UNIT_LABELS: Record<CartUnitSlug, string> = {
  km60: "KM 60",
  morrotes: "Morrotes",
};

const EMPTY_SERVER_CART: CartState = createEmptyCart("km60");

interface PendingUnitSwitch {
  nextUnitSlug: CartUnitSlug;
  pendingAdd?: {
    productId: string;
    qty: number;
    maxQty?: number;
  };
}

interface CartContextValue {
  cart: CartState;
  hydrated: boolean;
  itemCount: number;
  addItem: (
    unitSlug: CartUnitSlug,
    productId: string,
    qty?: number,
    maxQty?: number,
  ) => boolean;
  updateQty: (productId: string, qty: number, maxQty?: number) => void;
  removeItem: (productId: string) => void;
  clearCart: () => void;
  requestUnitSwitch: (nextUnitSlug: CartUnitSlug) => void;
}

const CartContext = createContext<CartContextValue | null>(null);

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined = undefined;
let cachedUnitCookie: CartUnitSlug | undefined = undefined;
let cachedCart: CartState = EMPTY_SERVER_CART;

function readUnitCookieClient(): CartUnitSlug {
  if (typeof document === "undefined") return "km60";
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${UNIT_COOKIE_NAME}=`));
  const val = match
    ? decodeURIComponent(match.slice(UNIT_COOKIE_NAME.length + 1))
    : "";
  return val === "morrotes" ? "morrotes" : "km60";
}

function writeUnitCookieClient(slug: CartUnitSlug): void {
  if (typeof document === "undefined") return;
  document.cookie = `${UNIT_COOKIE_NAME}=${encodeURIComponent(slug)}; path=/; max-age=${60 * 60 * 24 * 90}; SameSite=Lax`;
}

function getClientCartSnapshot(): CartState {
  if (typeof window === "undefined") {
    return EMPTY_SERVER_CART;
  }
  const fallback = readUnitCookieClient();
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(CART_STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRaw && fallback === cachedUnitCookie) {
    return cachedCart;
  }
  cachedRaw = raw;
  cachedUnitCookie = fallback;
  cachedCart = parseCartJson(raw, fallback);
  return cachedCart;
}

function getServerCartSnapshot(): CartState | null {
  return null;
}

function subscribeToCart(callback: () => void): () => void {
  listeners.add(callback);
  const onStorage = (event: StorageEvent) => {
    if (event.key === CART_STORAGE_KEY) {
      cachedRaw = undefined;
      callback();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(callback);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

function notifyCartListeners(): void {
  cachedRaw = undefined;
  for (const listener of listeners) {
    listener();
  }
}

function writeCartToStorage(cart: CartState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CART_STORAGE_KEY, serializeCart(cart));
  } catch {
    // Ignore storage quota or private-mode errors
  }
  writeUnitCookieClient(cart.unitSlug);
  notifyCartListeners();
}

export function CartProvider({ children }: { children: React.ReactNode }) {
  const snapshot = useSyncExternalStore(
    subscribeToCart,
    getClientCartSnapshot,
    getServerCartSnapshot,
  );
  const hydrated = snapshot !== null;
  const cart = snapshot ?? EMPTY_SERVER_CART;

  const [pendingSwitch, setPendingSwitch] = useState<PendingUnitSwitch | null>(
    null,
  );

  const addItem = useCallback(
    (
      unitSlug: CartUnitSlug,
      productId: string,
      qty = 1,
      maxQty?: number,
    ): boolean => {
      const current = getClientCartSnapshot();
      const res = addCartItem(current, unitSlug, productId, qty, maxQty);
      if (res.requiresUnitSwitchConfirm) {
        setPendingSwitch({
          nextUnitSlug: unitSlug,
          pendingAdd: { productId, qty, maxQty },
        });
        return false;
      }
      writeCartToStorage(res.next);
      return true;
    },
    [],
  );

  const updateQty = useCallback(
    (productId: string, qty: number, maxQty?: number) => {
      const current = getClientCartSnapshot();
      writeCartToStorage(updateCartItemQty(current, productId, qty, maxQty));
    },
    [],
  );

  const removeItem = useCallback((productId: string) => {
    const current = getClientCartSnapshot();
    writeCartToStorage(removeCartItem(current, productId));
  }, []);

  const clearCart = useCallback(() => {
    const current = getClientCartSnapshot();
    writeCartToStorage(createEmptyCart(current.unitSlug));
  }, []);

  const requestUnitSwitch = useCallback((nextUnitSlug: CartUnitSlug) => {
    const current = getClientCartSnapshot();
    if (nextUnitSlug === current.unitSlug) {
      writeUnitCookieClient(nextUnitSlug);
      notifyCartListeners();
      return;
    }
    if (current.items.length > 0) {
      setPendingSwitch({ nextUnitSlug });
      return;
    }
    writeCartToStorage(switchCartUnit(current, nextUnitSlug));
  }, []);

  const confirmUnitSwitch = useCallback(() => {
    if (!pendingSwitch) return;
    const current = getClientCartSnapshot();
    let next = switchCartUnit(current, pendingSwitch.nextUnitSlug);
    if (pendingSwitch.pendingAdd) {
      const added = addCartItem(
        next,
        pendingSwitch.nextUnitSlug,
        pendingSwitch.pendingAdd.productId,
        pendingSwitch.pendingAdd.qty,
        pendingSwitch.pendingAdd.maxQty,
      );
      next = added.next;
    }
    writeCartToStorage(next);
    setPendingSwitch(null);
  }, [pendingSwitch]);

  const value = useMemo<CartContextValue>(
    () => ({
      cart,
      hydrated,
      itemCount: countCartItems(cart),
      addItem,
      updateQty,
      removeItem,
      clearCart,
      requestUnitSwitch,
    }),
    [
      cart,
      hydrated,
      addItem,
      updateQty,
      removeItem,
      clearCart,
      requestUnitSwitch,
    ],
  );

  return (
    <CartContext.Provider value={value}>
      {children}

      <Dialog
        open={pendingSwitch !== null}
        onClose={() => setPendingSwitch(null)}
        title="Trocar de unidade?"
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-muted">
            Seu carrinho possui itens da unidade{" "}
            <strong className="text-ink">{UNIT_LABELS[cart.unitSlug]}</strong>.
            Trocar para{" "}
            <strong className="text-ink">
              {pendingSwitch ? UNIT_LABELS[pendingSwitch.nextUnitSlug] : ""}
            </strong>{" "}
            esvaziará o carrinho atual.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setPendingSwitch(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={confirmUnitSwitch}
            >
              Trocar e esvaziar carrinho
            </Button>
          </div>
        </div>
      </Dialog>
    </CartContext.Provider>
  );
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error("useCart must be used within CartProvider");
  }
  return ctx;
}
