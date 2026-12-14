"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Button,
  FormField,
  Input,
  Textarea,
} from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isOk } from "@/lib/result";
import {
  CHECKOUT_IDEMPOTENCY_STORAGE_KEY,
  type CartQuoteDto,
  type CheckoutPageDataDto,
} from "@/modules/orders/dto";
import { useCart } from "../CartProvider";
import { placeOrderAction, quoteCartAction } from "./actions";
import {
  DeliverySection,
  type SelectedDeliveryState,
} from "./DeliverySection";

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

function getOrCreateIdempotencyKey(): string {
  if (typeof window === "undefined") {
    return "00000000-0000-4000-8000-000000000000";
  }
  try {
    const existing = window.sessionStorage.getItem(
      CHECKOUT_IDEMPOTENCY_STORAGE_KEY,
    );
    if (existing && /^[0-9a-f-]{36}$/i.test(existing)) {
      return existing;
    }
    const created = window.crypto.randomUUID();
    window.sessionStorage.setItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY, created);
    return created;
  } catch {
    return window.crypto.randomUUID();
  }
}

function clearIdempotencyKey(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(CHECKOUT_IDEMPOTENCY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function CheckoutPageClient({
  initialData,
}: {
  initialData: CheckoutPageDataDto;
}) {
  const router = useRouter();
  const { cart, hydrated, clearCart } = useCart();

  const [quote, setQuote] = useState<CartQuoteDto | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [quoteTick, setQuoteTick] = useState(0);

  const [name, setName] = useState(initialData.prefill?.name ?? "");
  const [email, setEmail] = useState(initialData.prefill?.email ?? "");
  const [phone, setPhone] = useState(initialData.prefill?.phone ?? "");
  const [invoiceCpf, setInvoiceCpf] = useState("");
  const [acceptInvoiceCpfConsent, setAcceptInvoiceCpfConsent] = useState(false);
  const [note, setNote] = useState("");
  const [fulfillmentType, setFulfillmentType] = useState<"pickup" | "delivery">(
    "pickup",
  );
  const [deliveryState, setDeliveryState] =
    useState<SelectedDeliveryState | null>(null);
  const [paymentMode, setPaymentMode] = useState<"pay_at_store" | "online">(
    "pay_at_store",
  );
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [website, setWebsite] = useState(""); // Honeypot

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  const cartKey = `${cart.unitSlug}:${cart.items.map((i) => `${i.productId}=${i.qty}`).join(",")}:${quoteTick}`;
  const loadingQuote =
    hydrated && cart.items.length > 0 && loadedKey !== cartKey;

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
      } else {
        setSubmitError(res.error.message);
      }
      setLoadedKey(cartKey);
    });

    return () => {
      cancelled = true;
    };
  }, [cart, hydrated, cartKey]);

  const refreshQuote = useCallback(() => {
    setQuoteTick((t) => t + 1);
  }, []);

  if (!hydrated) {
    return (
      <div className="space-y-4">
        <h1 className="font-display text-2xl font-bold text-ink">
          Finalizar pedido
        </h1>
        <p className="text-sm text-ink-muted">Preparando checkout...</p>
      </div>
    );
  }

  if (cart.items.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="font-display text-2xl font-bold text-ink">
          Finalizar pedido
        </h1>
        <div className="rounded-xl border border-brand-200 bg-white p-8 text-center shadow-sm">
          <p className="text-sm text-ink-muted">
            Adicione produtos ao carrinho antes de finalizar o pedido.
          </p>
          <Link
            href="/produtos"
            className="mt-4 inline-flex items-center rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-800"
          >
            Ver produtos
          </Link>
        </div>
      </div>
    );
  }

  const unitInfo =
    initialData.units.find((u) => u.slug === cart.unitSlug) ??
    initialData.units[0];
  const isDeliveryAllowed = Boolean(
    unitInfo?.deliveryEnabled && initialData.onlinePaymentEnabled,
  );
  const effectiveFulfillmentType: "pickup" | "delivery" = isDeliveryAllowed
    ? fulfillmentType
    : "pickup";
  const hasAnyPaymentMethod =
    effectiveFulfillmentType === "delivery"
      ? initialData.onlinePaymentEnabled
      : initialData.payAtStoreEnabled || initialData.onlinePaymentEnabled;
  const effectivePaymentMode: "pay_at_store" | "online" =
    effectiveFulfillmentType === "delivery"
      ? "online"
      : initialData.payAtStoreEnabled && initialData.onlinePaymentEnabled
        ? paymentMode
        : initialData.onlinePaymentEnabled
          ? "online"
          : "pay_at_store";
  const isCheckoutBlocked =
    !hasAnyPaymentMethod ||
    (quote
      ? !quote.unit.storeEnabled ||
        !quote.unit.checkoutEnabled ||
        quote.unit.temporarilyClosed
      : unitInfo
        ? !unitInfo.checkoutEnabled || unitInfo.temporarilyClosed
        : true);

  const isOpenNow = quote
    ? quote.unit.isOpenNow
    : (unitInfo?.isOpenNow ?? true);
  const nextOpeningLabel = formatNextOpeningPt(
    quote ? quote.unit.nextOpening : (unitInfo?.nextOpening ?? null),
  );

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setFieldErrors({});

    if (!acceptTerms) {
      setFieldErrors({
        acceptTerms: [
          "Você precisa aceitar os Termos de Uso e a Política de Privacidade para continuar.",
        ],
      });
      return;
    }

    const trimmedCpf = invoiceCpf.trim();
    if (trimmedCpf.length > 0 && !acceptInvoiceCpfConsent) {
      setFieldErrors({
        acceptInvoiceCpfConsent: [
          "Confirme o consentimento específico para incluir o CPF na nota fiscal.",
        ],
      });
      return;
    }

    if (effectiveFulfillmentType === "delivery") {
      if (deliveryState?.isQuoting) {
        setSubmitError(
          "Aguarde o cálculo do frete para o endereço selecionado.",
        );
        return;
      }
      if (!deliveryState?.quote?.eligible) {
        setSubmitError(
          "Informe um endereço elegível em Tubarão e calcule o frete antes de continuar.",
        );
        return;
      }
      if (!deliveryState.slot) {
        setSubmitError("Selecione uma janela de entrega disponível.");
        return;
      }
    }

    setSubmitting(true);
    const idempotencyKey = getOrCreateIdempotencyKey();

    const res = await placeOrderAction({
      unitSlug: cart.unitSlug,
      fulfillmentType: effectiveFulfillmentType,
      paymentMode: effectivePaymentMode,
      contact: {
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
      },
      note: note.trim() || undefined,
      invoiceCpf: trimmedCpf || undefined,
      acceptInvoiceCpfConsent:
        trimmedCpf.length > 0 ? acceptInvoiceCpfConsent : false,
      acceptTerms,
      items: cart.items.map((item) => ({
        productId: item.productId,
        qty: item.qty,
      })),
      idempotencyKey,
      ...(effectiveFulfillmentType === "delivery" && deliveryState?.slot
        ? {
            delivery: {
              ...(deliveryState.savedAddressId
                ? { savedAddressId: deliveryState.savedAddressId }
                : { address: deliveryState.address }),
              slot: deliveryState.slot,
            },
          }
        : {}),
      website,
    });

    if (isOk(res)) {
      clearCart();
      clearIdempotencyKey();
      router.push(res.value.redirectTo);
      return;
    }

    setSubmitError(res.error.message);
    if (res.error.fieldErrors) {
      setFieldErrors(res.error.fieldErrors);
    }
    setSubmitting(false);
    // Refresh quote so any availability/price changes are visible immediately
    void refreshQuote();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-2xl font-bold text-ink">
          Finalizar pedido
        </h1>
        <Link
          href="/carrinho"
          className="text-sm font-semibold text-brand-700 hover:underline"
        >
          Voltar ao carrinho
        </Link>
      </div>

      {isCheckoutBlocked && (
        <div
          role="alert"
          className="rounded-xl border border-accent-700/30 bg-accent-50 p-4 text-sm text-accent-900"
        >
          <p className="font-semibold">Checkout indisponível nesta unidade</p>
          <p className="mt-1">
            {!hasAnyPaymentMethod
              ? "Nenhuma forma de pagamento está habilitada no momento."
              : quote?.unit.temporarilyClosed || unitInfo?.temporarilyClosed
                ? "Esta unidade está fechada temporariamente e não está recebendo pedidos no momento."
                : "Os pedidos online estão desativados nesta unidade no momento."}
          </p>
        </div>
      )}

      {!isCheckoutBlocked && !isOpenNow && (
        <div
          role="status"
          className="rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-ink"
        >
          <strong className="font-semibold text-brand-800">
            Fora do expediente:
          </strong>{" "}
          seu pedido será recebido normalmente e confirmado pela loja
          {nextOpeningLabel
            ? ` a partir de ${nextOpeningLabel}.`
            : " no próximo horário de atendimento."}
        </div>
      )}

      {quote && quote.warnings.length > 0 && (
        <div
          role="alert"
          className="space-y-1 rounded-xl border border-accent-700/30 bg-accent-50 p-4 text-sm text-accent-900"
        >
          <p className="font-semibold">Avisos do carrinho:</p>
          <ul className="list-disc space-y-1 pl-5">
            {quote.warnings.map((w, idx) => (
              <li key={`${w.code}-${w.productId ?? idx}`}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        noValidate
        className="grid gap-6 lg:grid-cols-3"
      >
        <div className="space-y-6 lg:col-span-2">
          {/* Step 1: Unit & Fulfillment */}
          <section
            aria-labelledby="checkout-step-1"
            className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
          >
            <h2
              id="checkout-step-1"
              className="font-display text-base font-bold text-ink"
            >
              1. Unidade e forma de recebimento
            </h2>

            {unitInfo && (
              <div className="rounded-lg border border-brand-100 bg-surface p-3 text-sm">
                <p className="font-semibold text-ink">{unitInfo.name}</p>
                {unitInfo.addressLine && (
                  <p className="text-xs text-ink-muted">
                    {unitInfo.addressLine}
                    {unitInfo.neighborhood ? ` — ${unitInfo.neighborhood}` : ""}
                    , {unitInfo.city}/{unitInfo.state}
                  </p>
                )}
              </div>
            )}

            <fieldset className="space-y-2">
              <legend className="text-xs font-semibold text-ink-muted">
                Escolha como deseja receber
              </legend>

              <label
                className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border-2 p-3 ${
                  effectiveFulfillmentType === "pickup"
                    ? "border-brand-700 bg-brand-50/50"
                    : "border-brand-200 bg-white"
                }`}
              >
                <input
                  type="radio"
                  name="fulfillmentType"
                  value="pickup"
                  checked={effectiveFulfillmentType === "pickup"}
                  onChange={() => setFulfillmentType("pickup")}
                  className="mt-0.5 h-4 w-4 accent-brand-700"
                />
                <span className="space-y-0.5 text-sm">
                  <span className="block font-semibold text-ink">
                    Retirada na loja (Grátis)
                  </span>
                  <span className="block text-xs text-ink-muted">
                    Avisaremos por e-mail assim que o pedido for confirmado e
                    separado para retirada.
                  </span>
                </span>
              </label>

              {isDeliveryAllowed ? (
                <label
                  className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border-2 p-3 ${
                    effectiveFulfillmentType === "delivery"
                      ? "border-brand-700 bg-brand-50/50"
                      : "border-brand-200 bg-white"
                  }`}
                >
                  <input
                    type="radio"
                    name="fulfillmentType"
                    value="delivery"
                    checked={effectiveFulfillmentType === "delivery"}
                    onChange={() => {
                      setFulfillmentType("delivery");
                      setPaymentMode("online");
                    }}
                    className="mt-0.5 h-4 w-4 accent-brand-700"
                  />
                  <span className="space-y-0.5 text-sm">
                    <span className="block font-semibold text-ink">
                      Entrega em Tubarão-SC
                    </span>
                    <span className="block text-xs text-ink-muted">
                      Calcule o frete por CEP e escolha a janela de entrega.
                      Exige pagamento online.
                    </span>
                  </span>
                </label>
              ) : (
                <label className="flex cursor-not-allowed items-start gap-3 rounded-lg border border-brand-100 bg-surface/60 p-3 opacity-70">
                  <input
                    type="radio"
                    name="fulfillmentType"
                    value="delivery"
                    disabled
                    className="mt-0.5 h-4 w-4"
                  />
                  <span className="space-y-0.5 text-sm">
                    <span className="flex items-center gap-2 font-semibold text-ink-muted">
                      <span>Entrega em Tubarão-SC</span>
                      <Badge tone="neutral">Em breve</Badge>
                    </span>
                    <span className="block text-xs text-ink-muted">
                      Entrega indisponível nesta unidade no momento.
                    </span>
                  </span>
                </label>
              )}
            </fieldset>

            {effectiveFulfillmentType === "delivery" && unitInfo && (
              <DeliverySection
                unitId={unitInfo.id}
                subtotalCents={quote?.subtotalCents ?? 0}
                savedAddresses={initialData.savedAddresses}
                onChange={setDeliveryState}
                slotRefreshKey={quoteTick}
              />
            )}
          </section>

          {/* Step 2: Contact */}
          <section
            aria-labelledby="checkout-step-2"
            className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="checkout-step-2"
                className="font-display text-base font-bold text-ink"
              >
                2. Seus dados de contato
              </h2>
              {initialData.prefill ? (
                <Badge tone="brand">Conta conectada</Badge>
              ) : (
                <span className="text-xs text-ink-muted">
                  Pedido como convidado ·{" "}
                  <Link
                    href="/conta/entrar"
                    className="font-semibold text-brand-700 hover:underline"
                  >
                    Entrar na minha conta
                  </Link>
                </span>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <FormField
                  id="checkout-name"
                  label="Nome completo *"
                  error={fieldErrors.contact?.[0] ?? fieldErrors.name?.[0]}
                >
                  <Input
                    id="checkout-name"
                    name="name"
                    type="text"
                    autoComplete="name"
                    required
                    maxLength={120}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Seu nome completo"
                  />
                </FormField>
              </div>

              <FormField
                id="checkout-email"
                label="E-mail *"
                hint="Enviaremos o link para acompanhar seu pedido."
                error={fieldErrors.email?.[0]}
              >
                <Input
                  id="checkout-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="voce@exemplo.com.br"
                />
              </FormField>

              <FormField
                id="checkout-phone"
                label="Telefone / WhatsApp com DDD *"
                hint="Ex.: (48) 99999-1234"
                error={fieldErrors.phone?.[0]}
              >
                <Input
                  id="checkout-phone"
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  required
                  maxLength={30}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="(48) 99999-1234"
                />
              </FormField>

              <div className="sm:col-span-2 space-y-2 border-t border-brand-100 pt-3">
                <FormField
                  id="checkout-invoice-cpf"
                  label="CPF na nota fiscal (opcional)"
                  hint="Opcional. Informe apenas se desejar o CPF impresso na nota fiscal."
                  error={fieldErrors.invoiceCpf?.[0]}
                >
                  <Input
                    id="checkout-invoice-cpf"
                    name="invoiceCpf"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={18}
                    value={invoiceCpf}
                    onChange={(e) => {
                      const next = e.target.value;
                      setInvoiceCpf(next);
                      if (!next.trim()) {
                        setAcceptInvoiceCpfConsent(false);
                      }
                    }}
                    placeholder="000.000.000-00"
                  />
                </FormField>

                {invoiceCpf.trim().length > 0 && (
                  <div className="space-y-1 rounded-lg border border-brand-200 bg-brand-50/50 p-3">
                    <label
                      htmlFor="checkout-cpf-consent"
                      className="flex cursor-pointer items-start gap-2.5 text-xs text-ink"
                    >
                      <input
                        id="checkout-cpf-consent"
                        type="checkbox"
                        checked={acceptInvoiceCpfConsent}
                        onChange={(e) =>
                          setAcceptInvoiceCpfConsent(e.target.checked)
                        }
                        aria-invalid={Boolean(
                          fieldErrors.acceptInvoiceCpfConsent?.[0],
                        )}
                        className="mt-0.5 h-4 w-4 rounded border-brand-200 accent-brand-700"
                      />
                      <span>
                        Autorizo o uso do meu CPF{" "}
                        <strong>
                          exclusivamente para emissão da nota fiscal
                        </strong>{" "}
                        deste pedido. O dado será armazenado de forma
                        criptografada e apagado automaticamente após{" "}
                        {initialData.cpfRetentionDays} dias da conclusão do
                        pedido (conforme a Política de Privacidade v
                        {initialData.legalVersions.privacyVersion}).
                      </span>
                    </label>
                    {fieldErrors.acceptInvoiceCpfConsent?.[0] && (
                      <p
                        role="alert"
                        className="text-xs font-medium text-accent-700"
                      >
                        {fieldErrors.acceptInvoiceCpfConsent[0]}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Step 3: Payment */}
          <section
            aria-labelledby="checkout-step-3"
            className="space-y-3 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
          >
            <h2
              id="checkout-step-3"
              className="font-display text-base font-bold text-ink"
            >
              3. Forma de pagamento
            </h2>

            <fieldset className="space-y-2.5">
              <legend className="sr-only">Escolha a forma de pagamento</legend>
              {effectiveFulfillmentType === "pickup" &&
                initialData.payAtStoreEnabled && (
                <label
                  className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border-2 p-3 ${
                    effectivePaymentMode === "pay_at_store"
                      ? "border-brand-700 bg-brand-50/50"
                      : "border-brand-200 bg-white"
                  }`}
                >
                  <input
                    type="radio"
                    name="paymentMode"
                    value="pay_at_store"
                    checked={effectivePaymentMode === "pay_at_store"}
                    onChange={() => setPaymentMode("pay_at_store")}
                    className="mt-0.5 h-4 w-4 accent-brand-700"
                  />
                  <span className="space-y-0.5 text-sm">
                    <span className="block font-semibold text-ink">
                      Pagar na loja
                    </span>
                    <span className="block text-xs text-ink-muted">
                      Você paga no balcão ao retirar o pedido (dinheiro, Pix ou
                      cartão).
                    </span>
                  </span>
                </label>
              )}

              {initialData.onlinePaymentEnabled && (
                <label
                  className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border-2 p-3 ${
                    effectivePaymentMode === "online"
                      ? "border-brand-700 bg-brand-50/50"
                      : "border-brand-200 bg-white"
                  }`}
                >
                  <input
                    type="radio"
                    name="paymentMode"
                    value="online"
                    checked={effectivePaymentMode === "online"}
                    onChange={() => setPaymentMode("online")}
                    className="mt-0.5 h-4 w-4 accent-brand-700"
                  />
                  <span className="space-y-0.5 text-sm">
                    <span className="block font-semibold text-ink">
                      {initialData.onlinePixEnabled
                        ? "Pagar online (Pix / Cartão)"
                        : "Pagar online (Cartão)"}
                    </span>
                    <span className="block text-xs text-ink-muted">
                      Após a loja confirmar os itens em estoque, você receberá
                      um link seguro para pagar online.
                      {effectiveFulfillmentType === "delivery"
                        ? " Pedidos para entrega exigem pagamento online."
                        : ""}
                    </span>
                  </span>
                </label>
              )}
              {!hasAnyPaymentMethod && (
                <p className="rounded-lg border border-accent-700/30 bg-accent-50 p-3 text-sm text-accent-900">
                  Nenhuma forma de pagamento está disponível no momento. Não é
                  possível finalizar o pedido.
                </p>
              )}
            </fieldset>
          </section>

          {/* Step 4: Note */}
          <section
            aria-labelledby="checkout-step-4"
            className="space-y-3 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
          >
            <h2
              id="checkout-step-4"
              className="font-display text-base font-bold text-ink"
            >
              4. Observação do pedido (opcional)
            </h2>

            <FormField
              id="checkout-note"
              label="Observação para a loja"
              hint={`Não informe dados de saúde, receitas ou medicamentos neste campo. (${note.length}/200 caracteres)`}
              error={fieldErrors.note?.[0]}
            >
              <Textarea
                id="checkout-note"
                name="note"
                rows={3}
                maxLength={200}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Ex.: outra pessoa fará a retirada..."
              />
            </FormField>
          </section>

          {/* Step 5: Terms & Submit */}
          <section
            aria-labelledby="checkout-step-5"
            className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
          >
            <h2
              id="checkout-step-5"
              className="font-display text-base font-bold text-ink"
            >
              5. Termos e confirmação
            </h2>

            {/* Honeypot field — hidden from real users and assistive tech (AC-7) */}
            <div className="hidden" aria-hidden="true">
              <label htmlFor="checkout-website">Website</label>
              <input
                id="checkout-website"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="checkout-accept-terms"
                className="flex cursor-pointer items-start gap-2.5 text-sm text-ink"
              >
                <input
                  id="checkout-accept-terms"
                  type="checkbox"
                  checked={acceptTerms}
                  onChange={(e) => setAcceptTerms(e.target.checked)}
                  aria-invalid={Boolean(fieldErrors.acceptTerms?.[0])}
                  className="mt-1 h-4 w-4 rounded border-brand-200 accent-brand-700"
                />
                <span>
                  Li e aceito os{" "}
                  <Link
                    href="/termos"
                    target="_blank"
                    className="font-semibold text-brand-700 underline"
                  >
                    Termos de Uso (v{initialData.legalVersions.termsVersion})
                  </Link>{" "}
                  e a{" "}
                  <Link
                    href="/privacidade"
                    target="_blank"
                    className="font-semibold text-brand-700 underline"
                  >
                    Política de Privacidade (v
                    {initialData.legalVersions.privacyVersion})
                  </Link>
                  .
                </span>
              </label>
              {fieldErrors.acceptTerms?.[0] && (
                <p role="alert" className="text-xs font-medium text-accent-700">
                  {fieldErrors.acceptTerms[0]}
                </p>
              )}
            </div>

            {submitError && (
              <div
                role="alert"
                className="rounded-lg border border-accent-700/30 bg-accent-50 p-3 text-sm text-accent-900"
              >
                {submitError}
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              disabled={
                submitting ||
                loadingQuote ||
                isCheckoutBlocked ||
                Boolean(quote && !quote.canCheckout) ||
                (effectiveFulfillmentType === "delivery" &&
                  Boolean(deliveryState?.isQuoting))
              }
              className="w-full"
            >
              {submitting ? "Enviando pedido..." : "Enviar pedido para confirmação"}
            </Button>
          </section>
        </div>

        {/* Order review sidebar */}
        <aside
          aria-label="Revisão dos itens"
          className="h-fit space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
        >
          <h2 className="font-display text-base font-bold text-ink">
            Resumo do pedido
          </h2>

          {loadingQuote && !quote ? (
            <p className="text-sm text-ink-muted">Atualizando valores...</p>
          ) : quote ? (
            <>
              <ul className="divide-y divide-brand-100 text-sm">
                {quote.lines.map((line) => (
                  <li
                    key={line.productId}
                    className="flex items-start justify-between gap-2 py-2"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{line.name}</p>
                      <p className="text-xs text-ink-muted">
                        {line.requestedQty} ×{" "}
                        {formatBrl(cents(line.effectivePriceCents))}
                      </p>
                    </div>
                    <span className="shrink-0 font-semibold text-ink">
                      {formatBrl(cents(line.lineTotalCents))}
                    </span>
                  </li>
                ))}
              </ul>

              <dl className="space-y-2 border-t border-brand-100 pt-3 text-sm">
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Subtotal</dt>
                  <dd className="font-semibold text-ink">
                    {formatBrl(cents(quote.subtotalCents))}
                  </dd>
                </div>
                {effectiveFulfillmentType === "delivery" ? (
                  <div className="flex justify-between">
                    <dt className="text-ink-muted">Frete</dt>
                    <dd className="font-semibold text-brand-700">
                      {deliveryState?.isQuoting
                        ? "Calculando..."
                        : deliveryState?.quote?.eligible
                          ? deliveryState.quote.freeDelivery ||
                            deliveryState.quote.feeCents === 0
                            ? "Grátis"
                            : formatBrl(cents(deliveryState.quote.feeCents))
                          : "A calcular"}
                    </dd>
                  </div>
                ) : (
                  <div className="flex justify-between">
                    <dt className="text-ink-muted">Retirada</dt>
                    <dd className="font-semibold text-brand-700">Grátis</dd>
                  </div>
                )}
                <div className="flex justify-between border-t border-brand-100 pt-2 text-base font-bold text-ink">
                  <dt>Total</dt>
                  <dd className="text-brand-800">
                    {formatBrl(
                      cents(
                        quote.subtotalCents +
                          (effectiveFulfillmentType === "delivery" &&
                          deliveryState?.quote?.eligible
                            ? deliveryState.quote.feeCents
                            : 0),
                      ),
                    )}
                  </dd>
                </div>
              </dl>
            </>
          ) : null}
        </aside>
      </form>
    </div>
  );
}
