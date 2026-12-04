"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { isOk } from "@/lib/result";
import { cents, formatBrl } from "@/lib/money";
import type { CartQuoteDto } from "@/modules/orders/dto";
import { useCart } from "./CartProvider";
import { quoteCartAction } from "./checkout/actions";

export function MiniCartClient() {
  const { cart, hydrated, itemCount, removeItem } = useCart();
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState<CartQuoteDto | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  const cartKey = `${cart.unitSlug}:${cart.items.map((i) => `${i.productId}=${i.qty}`).join(",")}`;
  const loading = open && hydrated && cart.items.length > 0 && loadedKey !== cartKey;

  useEffect(() => {
    if (!open || !hydrated || cart.items.length === 0) return;

    let cancelled = false;
    void quoteCartAction({
      unitSlug: cart.unitSlug,
      items: cart.items,
    }).then((res) => {
      if (cancelled) return;
      if (isOk(res)) {
        setQuote(res.value);
      }
      setLoadedKey(cartKey);
    });

    return () => {
      cancelled = true;
    };
  }, [open, hydrated, cart, cartKey]);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-controls="mini-cart-panel"
        aria-label={`Abrir carrinho (${hydrated ? itemCount : 0} itens)`}
        className="inline-flex items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-800 hover:bg-brand-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
      >
        <span>Carrinho</span>
        <span
          data-testid="mini-cart-count"
          className="inline-flex min-w-5 items-center justify-center rounded-full bg-brand-700 px-1.5 py-0.5 text-[11px] font-bold text-white"
        >
          {hydrated ? itemCount : 0}
        </span>
      </button>

      {open && (
        <div
          id="mini-cart-panel"
          role="region"
          aria-label="Resumo do carrinho"
          className="absolute right-0 z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-brand-200 bg-white p-4 shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-brand-100 pb-2">
            <h2 className="font-display text-sm font-bold text-ink">
              Seu carrinho
            </h2>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded px-2 py-0.5 text-xs font-semibold text-ink-muted hover:bg-brand-50 hover:text-ink"
            >
              Fechar
            </button>
          </div>

          {cart.items.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-muted">
              Seu carrinho está vazio.
            </p>
          ) : loading ? (
            <p className="py-4 text-center text-xs text-ink-muted">
              Atualizando preços...
            </p>
          ) : quote ? (
            <div className="mt-3 space-y-3">
              <p className="text-xs text-ink-muted">
                Unidade:{" "}
                <strong className="text-ink">{quote.unit.unitShortName}</strong>
              </p>

              <ul className="max-h-56 divide-y divide-brand-100 overflow-y-auto">
                {quote.lines.map((line) => (
                  <li
                    key={line.productId}
                    className="flex items-start justify-between gap-2 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-ink">
                        {line.name}
                      </p>
                      <p className="text-ink-muted">
                        {line.requestedQty} ×{" "}
                        {formatBrl(cents(line.effectivePriceCents))}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeItem(line.productId)}
                      aria-label={`Remover ${line.name}`}
                      className="text-xs font-semibold text-accent-700 hover:underline"
                    >
                      Remover
                    </button>
                  </li>
                ))}
              </ul>

              <div className="flex items-center justify-between border-t border-brand-100 pt-2 text-sm font-bold text-ink">
                <span>Total</span>
                <span className="text-brand-800">
                  {formatBrl(cents(quote.totalCents))}
                </span>
              </div>

              <div className="flex gap-2">
                <Link
                  href="/carrinho"
                  onClick={() => setOpen(false)}
                  className="flex-1 rounded-lg border border-brand-200 bg-white px-3 py-2 text-center text-xs font-semibold text-ink hover:bg-brand-50"
                >
                  Ver carrinho
                </Link>
                <Link
                  href="/checkout"
                  onClick={() => setOpen(false)}
                  className="flex-1 rounded-lg bg-brand-700 px-3 py-2 text-center text-xs font-semibold text-white hover:bg-brand-800"
                >
                  Finalizar
                </Link>
              </div>
            </div>
          ) : (
            <div className="mt-3 space-y-2 text-center">
              <p className="text-xs text-ink-muted">
                {itemCount} item(ns) no carrinho.
              </p>
              <Link
                href="/carrinho"
                onClick={() => setOpen(false)}
                className="inline-block rounded-lg bg-brand-700 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-800"
              >
                Abrir carrinho
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
