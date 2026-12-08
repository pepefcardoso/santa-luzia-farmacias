"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge, Button, ProductImage } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isOk } from "@/lib/result";
import type { CartQuoteDto } from "@/modules/orders/dto";
import { useCart } from "../CartProvider";
import { quoteCartAction } from "../checkout/actions";

function formatNextOpeningPt(iso: string | null): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return null;
  }
}

export function CartPageClient() {
  const { cart, hydrated, updateQty, removeItem, clearCart } = useCart();
  const [quote, setQuote] = useState<CartQuoteDto | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const cartKey = `${cart.unitSlug}:${cart.items.map((i) => `${i.productId}=${i.qty}`).join(",")}`;
  const loading = hydrated && cart.items.length > 0 && loadedKey !== cartKey;

  useEffect(() => {
    if (!hydrated || cart.items.length === 0) return;

    let cancelled = false;
    void quoteCartAction({
      unitSlug: cart.unitSlug,
      items: cart.items,
    }).then((res) => {
      if (cancelled) return;
      if (isOk(res)) {
        setQuote(res.value);
        setErrorMsg(null);
      } else {
        setErrorMsg(res.error.message);
      }
      setLoadedKey(cartKey);
    });

    return () => {
      cancelled = true;
    };
  }, [cart, hydrated, cartKey]);

  if (!hydrated) {
    return (
      <div className="space-y-4">
        <h1 className="font-display text-2xl font-bold text-ink">
          Seu carrinho
        </h1>
        <p className="text-sm text-ink-muted">Carregando carrinho...</p>
      </div>
    );
  }

  if (cart.items.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="font-display text-2xl font-bold text-ink">
          Seu carrinho
        </h1>
        <div className="rounded-xl border border-brand-200 bg-white p-8 text-center shadow-sm">
          <p className="text-sm text-ink-muted">
            Seu carrinho está vazio no momento.
          </p>
          <Link
            href="/produtos"
            className="mt-4 inline-flex items-center rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          >
            Ver produtos
          </Link>
        </div>
      </div>
    );
  }

  const nextOpeningLabel = formatNextOpeningPt(quote?.unit.nextOpening ?? null);
  const removedIds =
    quote?.warnings
      .filter((w) => w.code === "PRODUCT_REMOVED" && w.productId)
      .map((w) => w.productId!) ?? [];

  function handleFixUnavailable() {
    if (!quote) return;
    for (const id of removedIds) {
      removeItem(id);
    }
    for (const line of quote.lines) {
      if (line.availability === "out" || line.maxQty <= 0) {
        removeItem(line.productId);
      } else if (line.requestedQty > line.maxQty) {
        updateQty(line.productId, line.maxQty, line.maxQty);
      }
    }
  }

  const hasFixableItemIssues =
    removedIds.length > 0 ||
    Boolean(
      quote?.warnings.some(
        (w) => w.code === "OUT_OF_STOCK" || w.code === "MAX_QTY_EXCEEDED",
      ),
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Seu carrinho
          </h1>
          {quote && (
            <p className="mt-1 text-sm text-ink-muted">
              Unidade selecionada:{" "}
              <strong className="text-ink">{quote.unit.unitName}</strong>
            </p>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={clearCart}
        >
          Esvaziar carrinho
        </Button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-accent-700/30 bg-accent-50 p-4 text-sm text-accent-900"
        >
          {errorMsg}
        </div>
      )}

      {/* Out-of-hours notice (order still allowed) */}
      {quote &&
        quote.unit.storeEnabled &&
        quote.unit.checkoutEnabled &&
        !quote.unit.temporarilyClosed &&
        !quote.unit.isOpenNow && (
          <div
            role="status"
            className="rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-ink"
          >
            <strong className="font-semibold text-brand-800">
              Fora do expediente:
            </strong>{" "}
            você pode enviar seu pedido agora e ele será confirmado pela loja
            {nextOpeningLabel
              ? ` a partir de ${nextOpeningLabel}.`
              : " no próximo horário de atendimento."}
          </div>
        )}

      {/* Warnings */}
      {quote && quote.warnings.length > 0 && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-accent-700/30 bg-accent-50 p-4 text-sm text-accent-900"
        >
          <p className="font-semibold">Atenção antes de finalizar:</p>
          <ul className="list-disc space-y-1 pl-5">
            {quote.warnings.map((w, idx) => (
              <li key={`${w.code}-${w.productId ?? idx}`}>{w.message}</li>
            ))}
          </ul>
          {hasFixableItemIssues && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleFixUnavailable}
            >
              Ajustar itens indisponíveis automaticamente
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Cart lines */}
        <section
          aria-label="Itens do carrinho"
          className="space-y-3 lg:col-span-2"
        >
          {loading && !quote ? (
            <div className="rounded-xl border border-brand-200 bg-white p-6 text-sm text-ink-muted">
              Consultando preços e disponibilidade atualizados...
            </div>
          ) : quote && quote.lines.length > 0 ? (
            <ul className="divide-y divide-brand-100 rounded-xl border border-brand-200 bg-white shadow-sm">
              {quote.lines.map((line) => {
                const badgeTone =
                  line.availability === "available"
                    ? "brand"
                    : line.availability === "low"
                      ? "warning"
                      : "danger";
                return (
                  <li
                    key={line.productId}
                    className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-start gap-3">
                      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-brand-100 bg-surface">
                        {line.primaryImage ? (
                          <ProductImage
                            storageKey={line.primaryImage.storageKey}
                            alt={line.primaryImage.alt}
                            width={line.primaryImage.width}
                            height={line.primaryImage.height}
                            sizes="64px"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[11px] text-ink-muted">
                            Sem foto
                          </div>
                        )}
                      </div>

                      <div className="space-y-1">
                        <Link
                          href={`/produtos/${line.slug}`}
                          className="font-display text-sm font-bold text-ink hover:text-brand-700 hover:underline"
                        >
                          {line.name}
                        </Link>
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="text-sm font-bold text-brand-800">
                            {formatBrl(cents(line.effectivePriceCents))}
                          </span>
                          {line.hasActivePromo && (
                            <span className="text-xs text-ink-muted line-through">
                              {formatBrl(cents(line.priceCents))}
                            </span>
                          )}
                          <Badge tone={badgeTone}>
                            {line.availabilityLabel}
                          </Badge>
                        </div>
                        {line.maxQty > 0 && (
                          <p className="text-xs text-ink-muted">
                            Máximo neste pedido: {line.maxQty}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                      <div className="inline-flex items-center rounded-lg border border-brand-200 bg-white">
                        <button
                          type="button"
                          onClick={() =>
                            updateQty(
                              line.productId,
                              line.requestedQty - 1,
                              line.maxQty || undefined,
                            )
                          }
                          aria-label={`Diminuir quantidade de ${line.name}`}
                          className="min-h-9 min-w-9 px-2.5 text-sm font-bold text-ink hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-700"
                        >
                          −
                        </button>
                        <span
                          aria-label={`Quantidade de ${line.name}`}
                          className="min-w-8 text-center text-sm font-semibold text-ink"
                        >
                          {line.requestedQty}
                        </span>
                        <button
                          type="button"
                          disabled={
                            line.maxQty <= 0 || line.requestedQty >= line.maxQty
                          }
                          onClick={() =>
                            updateQty(
                              line.productId,
                              line.requestedQty + 1,
                              line.maxQty,
                            )
                          }
                          aria-label={`Aumentar quantidade de ${line.name}`}
                          className="min-h-9 min-w-9 px-2.5 text-sm font-bold text-ink hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-brand-700"
                        >
                          +
                        </button>
                      </div>

                      <div className="text-right">
                        <p className="text-sm font-bold text-ink">
                          {formatBrl(cents(line.lineTotalCents))}
                        </p>
                        <button
                          type="button"
                          onClick={() => removeItem(line.productId)}
                          className="text-xs font-semibold text-accent-700 hover:underline"
                        >
                          Remover
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="rounded-xl border border-brand-200 bg-white p-6 text-sm text-ink-muted">
              Nenhum item disponível para cotação. Remova os itens indisponíveis
              ou volte ao catálogo.
            </div>
          )}
        </section>

        {/* Summary */}
        <aside
          aria-label="Resumo do pedido"
          className="h-fit space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
        >
          <h2 className="font-display text-base font-bold text-ink">
            Resumo do pedido
          </h2>

          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-muted">Subtotal</dt>
              <dd className="font-semibold text-ink">
                {quote ? formatBrl(cents(quote.subtotalCents)) : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-muted">Retirada na loja</dt>
              <dd className="font-semibold text-brand-700">Grátis</dd>
            </div>
            <div className="flex justify-between border-t border-brand-100 pt-2 text-base font-bold text-ink">
              <dt>Total</dt>
              <dd className="text-brand-800">
                {quote ? formatBrl(cents(quote.totalCents)) : "—"}
              </dd>
            </div>
          </dl>

          {quote && quote.minAmountCents > 0 && (
            <p className="text-xs text-ink-muted">
              Valor mínimo do pedido:{" "}
              {formatBrl(cents(quote.minAmountCents))}
            </p>
          )}

          <p className="text-xs text-ink-muted">
            Os preços e a disponibilidade são confirmados pela loja antes da
            separação. O pagamento é feito na retirada.
          </p>

          <div className="space-y-2">
            {quote?.canCheckout ? (
              <Link
                href="/checkout"
                className="flex w-full items-center justify-center rounded-lg bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
              >
                Ir para o checkout
              </Link>
            ) : (
              <Button type="button" variant="primary" disabled className="w-full">
                Ir para o checkout
              </Button>
            )}

            <Link
              href="/produtos"
              className="flex w-full items-center justify-center rounded-lg border border-brand-200 bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-brand-50"
            >
              Continuar comprando
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
