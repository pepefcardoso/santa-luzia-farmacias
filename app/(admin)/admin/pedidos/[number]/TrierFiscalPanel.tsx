"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import {
  Badge,
  Button,
  Dialog,
  FormField,
  Input,
  Textarea,
  Toast,
  type BadgeTone,
} from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isErr } from "@/lib/result";
import {
  FISCAL_STATUS_LABELS_PT,
  formatDeliveryAddressLine,
  formatNfeAccessKey,
  formatTrierLaunchText,
  FULFILLMENT_TYPE_LABELS_PT,
  MASKED_CPF,
  PAYMENT_MODE_LABELS_PT,
  STORE_PAYMENT_METHOD_LABELS_PT,
  type FiscalStatus,
  type StaffOrderDetailDto,
} from "@/modules/orders/dto";
import {
  markOrderEnteredAction,
  markOrderInvoicedAction,
  revealOrderCpfAction,
  revertOrderFiscalAction,
} from "../actions";

function fiscalBadgeTone(status: FiscalStatus): BadgeTone {
  if (status === "invoiced" || status === "entered") return "brand";
  return "warning";
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function CopyFieldButton({
  value,
  label,
  copiedKey,
  fieldKey,
  onCopy,
}: {
  value: string;
  label: string;
  copiedKey: string | null;
  fieldKey: string;
  onCopy: (key: string, value: string) => void;
}) {
  const isCopied = copiedKey === fieldKey;
  return (
    <button
      type="button"
      onClick={() => onCopy(fieldKey, value)}
      aria-label={`Copiar ${label}`}
      className="inline-flex min-h-[36px] shrink-0 items-center rounded-md border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-brand-800 hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
    >
      {isCopied ? "Copiado" : "Copiar"}
    </button>
  );
}

export function TrierFiscalPanel({ order }: { order: StaffOrderDetailDto }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Fiscal track form states
  const [saleNumber, setSaleNumber] = useState(order.trierSaleNumber ?? "");
  const [invoiceNumber, setInvoiceNumber] = useState(
    order.trierInvoiceNumber ?? "",
  );
  const [invoiceKey, setInvoiceKey] = useState(order.trierInvoiceKey ?? "");
  const [revertOpen, setRevertOpen] = useState(false);
  const [revertReason, setRevertReason] = useState("");

  // Local-only state for revealed CPF (NEVER stored in URL, global state, or storage)
  const [revealedCpf, setRevealedCpf] = useState<{
    orderId: string;
    formatted: string;
    digits: string;
  } | null>(null);
  const [revealingCpf, setRevealingCpf] = useState(false);

  const activeRevealedCpf =
    revealedCpf && revealedCpf.orderId === order.id ? revealedCpf : null;

  const activeItems = useMemo(
    () => order.items.filter((i) => i.quantity > 0),
    [order.items],
  );

  const deliveryAddressLine = useMemo(
    () => formatDeliveryAddressLine(order.deliveryAddress),
    [order.deliveryAddress],
  );

  const paymentSummary = useMemo(() => {
    const mode = PAYMENT_MODE_LABELS_PT[order.paymentMode];
    if (order.storePaymentMethod) {
      const method =
        STORE_PAYMENT_METHOD_LABELS_PT[order.storePaymentMethod] ??
        order.storePaymentMethod;
      const amount = formatBrl(
        cents(order.storePaymentAmountCents ?? order.totalCents),
      );
      return `${mode} — ${method} (${amount})`;
    }
    return `${mode} (${formatBrl(cents(order.totalCents))})`;
  }, [
    order.paymentMode,
    order.storePaymentMethod,
    order.storePaymentAmountCents,
    order.totalCents,
  ]);

  const copyAllText = useMemo(
    () =>
      formatTrierLaunchText({
        number: order.number,
        createdAt: order.createdAt,
        unitName: order.unitName,
        fulfillmentType: order.fulfillmentType,
        paymentMode: order.paymentMode,
        storePaymentMethod: order.storePaymentMethod,
        storePaymentAmountCents: order.storePaymentAmountCents,
        contactName: order.contact.name,
        contactPhone: order.contact.phone,
        deliveryAddress: order.deliveryAddress,
        hasInvoiceCpf: order.hasInvoiceCpf,
        subtotalCents: order.subtotalCents,
        discountCents: order.discountCents,
        shippingCents: order.shippingCents,
        totalCents: order.totalCents,
        items: order.items,
      }),
    [order],
  );

  const handleCopy = async (key: string, value: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2000);
    } else {
      setFeedback({
        tone: "danger",
        message: "Não foi possível copiar para a área de transferência.",
      });
    }
  };

  const handleMarkEntered = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await markOrderEnteredAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        trierSaleNumber: saleNumber.trim(),
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setFeedback({
        tone: "brand",
        message: "Pedido marcado como lançado no Trier.",
      });
      router.refresh();
    });
  };

  const handleMarkInvoiced = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await markOrderInvoicedAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        trierInvoiceNumber: invoiceNumber.trim(),
        trierInvoiceKey: invoiceKey.trim() || undefined,
      });
      if (isErr(res)) {
        const firstFieldErr = res.error.fieldErrors
          ? Object.values(res.error.fieldErrors).flat()[0]
          : undefined;
        setFeedback({
          tone: "danger",
          message: firstFieldErr ?? res.error.message,
        });
        return;
      }
      setFeedback({
        tone: "brand",
        message: "Nota fiscal registrada com sucesso.",
      });
      router.refresh();
    });
  };

  const handleRevertFiscal = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    startTransition(async () => {
      const res = await revertOrderFiscalAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        reason: revertReason.trim(),
      });
      if (isErr(res)) {
        const firstFieldErr = res.error.fieldErrors
          ? Object.values(res.error.fieldErrors).flat()[0]
          : undefined;
        setFeedback({
          tone: "danger",
          message: firstFieldErr ?? res.error.message,
        });
        return;
      }
      setRevertOpen(false);
      setRevertReason("");
      setFeedback({
        tone: "brand",
        message: "Status fiscal revertido com auditoria registrada.",
      });
      router.refresh();
    });
  };

  const handleRevealCpf = async () => {
    setFeedback(null);
    setRevealingCpf(true);
    try {
      const res = await revealOrderCpfAction({
        orderId: order.id,
        unitId: order.unitId,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setRevealedCpf({
        orderId: order.id,
        formatted: res.value.cpfFormatted,
        digits: res.value.cpfDigits,
      });
    } finally {
      setRevealingCpf(false);
    }
  };

  const canRecord = order.allowedActions.canRecordTrier;

  return (
    <section
      aria-labelledby="trier-fiscal-heading"
      className="space-y-5 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2
            id="trier-fiscal-heading"
            className="font-display text-lg font-bold text-ink"
          >
            Lançar no Trier e trilho fiscal
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            Trilho fiscal independente — não bloqueia a separação nem a
            conclusão do pedido.
          </p>
        </div>
        <Badge tone={fiscalBadgeTone(order.fiscalStatus)}>
          {FISCAL_STATUS_LABELS_PT[order.fiscalStatus]}
        </Badge>
      </div>

      {feedback && <Toast tone={feedback.tone} message={feedback.message} />}

      {/* CPF na nota */}
      <div className="rounded-lg border border-brand-100 bg-surface p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
              CPF na nota
            </p>
            {order.hasInvoiceCpf ? (
              <p
                className="mt-1 font-mono text-sm font-bold text-ink"
                data-testid="invoice-cpf-value"
              >
                {activeRevealedCpf ? activeRevealedCpf.formatted : MASKED_CPF}
              </p>
            ) : (
              <p className="mt-1 text-sm text-ink-muted">
                Não solicitado pelo cliente
              </p>
            )}
          </div>

          {order.hasInvoiceCpf && canRecord && (
            <div className="flex flex-wrap gap-2">
              {activeRevealedCpf ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="min-h-[44px]"
                    onClick={() =>
                      handleCopy("cpf", activeRevealedCpf.digits)
                    }
                  >
                    {copiedKey === "cpf" ? "CPF copiado" : "Copiar CPF"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="min-h-[44px]"
                    onClick={() => setRevealedCpf(null)}
                  >
                    Ocultar
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="min-h-[44px]"
                  disabled={revealingCpf}
                  onClick={handleRevealCpf}
                >
                  {revealingCpf ? "Revelando..." : "Revelar CPF"}
                </Button>
              )}
            </div>
          )}
        </div>
        {order.hasInvoiceCpf && (
          <p className="mt-1.5 text-xs text-ink-muted">
            A revelação do CPF é registrada em auditoria e não permanece salva
            na tela.
          </p>
        )}
      </div>

      {/* Trilho fiscal actions */}
      {canRecord && (
        <div className="space-y-3 rounded-lg border border-brand-200 bg-brand-50/40 p-4">
          <h3 className="font-display text-sm font-bold text-ink">
            Andamento fiscal no Trier
          </h3>

          {order.fiscalStatus === "not_entered" && (
            <form onSubmit={handleMarkEntered} className="space-y-3">
              <FormField
                id="trier-sale-number"
                label="Número da venda no Trier *"
                hint="Informe o número gerado ao lançar a venda no PDV."
              >
                <Input
                  id="trier-sale-number"
                  type="text"
                  required
                  maxLength={60}
                  value={saleNumber}
                  onChange={(e) => setSaleNumber(e.target.value)}
                  placeholder="Ex.: 987654"
                />
              </FormField>
              <Button
                type="submit"
                size="sm"
                className="min-h-[44px]"
                disabled={isPending || saleNumber.trim().length === 0}
              >
                {isPending ? "Salvando..." : "Marquei no Trier"}
              </Button>
            </form>
          )}

          {order.fiscalStatus === "entered" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  <strong className="text-ink-muted">Venda Trier:</strong>{" "}
                  <span className="font-mono font-bold text-ink">
                    {order.trierSaleNumber}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-[44px]"
                  disabled={isPending}
                  onClick={() => {
                    setRevertReason("");
                    setRevertOpen(true);
                  }}
                >
                  Voltar para pendente
                </Button>
              </div>

              <form onSubmit={handleMarkInvoiced} className="space-y-3">
                <FormField
                  id="trier-invoice-number"
                  label="Número da NF *"
                >
                  <Input
                    id="trier-invoice-number"
                    type="text"
                    required
                    maxLength={60}
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder="Ex.: 001234"
                  />
                </FormField>

                <FormField
                  id="trier-invoice-key"
                  label="Chave de acesso da NF (opcional, 44 dígitos)"
                  hint="Se informada, validamos o dígito verificador da SEFAZ."
                >
                  <Input
                    id="trier-invoice-key"
                    type="text"
                    inputMode="numeric"
                    maxLength={64}
                    value={invoiceKey}
                    onChange={(e) => setInvoiceKey(e.target.value)}
                    placeholder="44 dígitos numéricos"
                  />
                </FormField>

                <Button
                  type="submit"
                  size="sm"
                  className="min-h-[44px]"
                  disabled={isPending || invoiceNumber.trim().length === 0}
                >
                  {isPending ? "Salvando..." : "NF emitida"}
                </Button>
              </form>
            </div>
          )}

          {order.fiscalStatus === "invoiced" && (
            <div className="space-y-2 text-sm">
              <p>
                <strong className="text-ink-muted">Venda Trier:</strong>{" "}
                <span className="font-mono font-bold text-ink">
                  {order.trierSaleNumber ?? "—"}
                </span>
              </p>
              <p>
                <strong className="text-ink-muted">Número da NF:</strong>{" "}
                <span className="font-mono font-bold text-ink">
                  {order.trierInvoiceNumber ?? "—"}
                </span>
              </p>
              {order.trierInvoiceKey && (
                <p className="break-all">
                  <strong className="text-ink-muted">Chave NF:</strong>{" "}
                  <span className="font-mono text-xs text-ink">
                    {formatNfeAccessKey(order.trierInvoiceKey)}
                  </span>
                </p>
              )}
              <div className="pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-[44px]"
                  disabled={isPending}
                  onClick={() => {
                    setRevertReason("");
                    setRevertOpen(true);
                  }}
                >
                  Voltar para lançado no Trier
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Copy-for-Trier summary & items */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-ink">
              Dados para copiar no Trier (itens atuais)
            </h3>
            <p className="text-xs text-ink-muted">
              Formato provisório aguardando amostra real do PDV.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="primary"
            className="min-h-[44px]"
            onClick={() => handleCopy("all", copyAllText)}
          >
            {copiedKey === "all" ? "Tudo copiado!" : "Copiar tudo"}
          </Button>
        </div>

        {/* Summary fields with copy per field */}
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-100 p-2.5">
            <div className="min-w-0">
              <span className="block text-ink-muted">Cliente</span>
              <span className="block truncate font-semibold text-ink">
                {order.contact.name}
              </span>
            </div>
            <CopyFieldButton
              value={order.contact.name}
              label="nome do cliente"
              copiedKey={copiedKey}
              fieldKey="contact-name"
              onCopy={handleCopy}
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-100 p-2.5">
            <div className="min-w-0">
              <span className="block text-ink-muted">Telefone</span>
              <span className="block truncate font-semibold text-ink">
                {order.contact.phone}
              </span>
            </div>
            <CopyFieldButton
              value={order.contact.phone}
              label="telefone do cliente"
              copiedKey={copiedKey}
              fieldKey="contact-phone"
              onCopy={handleCopy}
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-100 p-2.5">
            <div className="min-w-0">
              <span className="block text-ink-muted">Pagamento / Valor</span>
              <span className="block truncate font-semibold text-ink">
                {paymentSummary}
              </span>
            </div>
            <CopyFieldButton
              value={paymentSummary}
              label="forma de pagamento e valor"
              copiedKey={copiedKey}
              fieldKey="payment"
              onCopy={handleCopy}
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-100 p-2.5">
            <div className="min-w-0">
              <span className="block text-ink-muted">
                Modalidade / Endereço ({FULFILLMENT_TYPE_LABELS_PT[order.fulfillmentType]})
              </span>
              <span className="block truncate font-semibold text-ink">
                {deliveryAddressLine ?? "Retirada na loja"}
              </span>
            </div>
            {deliveryAddressLine && (
              <CopyFieldButton
                value={deliveryAddressLine}
                label="endereço de entrega"
                copiedKey={copiedKey}
                fieldKey="address"
                onCopy={handleCopy}
              />
            )}
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-100 p-2.5">
            <div className="min-w-0">
              <span className="block text-ink-muted">Frete</span>
              <span className="block font-semibold text-ink">
                {formatBrl(cents(order.shippingCents))}
              </span>
            </div>
            <CopyFieldButton
              value={formatBrl(cents(order.shippingCents))}
              label="valor do frete"
              copiedKey={copiedKey}
              fieldKey="shipping"
              onCopy={handleCopy}
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-brand-100 p-2.5">
            <div className="min-w-0">
              <span className="block text-ink-muted">Total</span>
              <span className="block font-bold text-brand-800">
                {formatBrl(cents(order.totalCents))}
              </span>
            </div>
            <CopyFieldButton
              value={formatBrl(cents(order.totalCents))}
              label="valor total"
              copiedKey={copiedKey}
              fieldKey="total"
              onCopy={handleCopy}
            />
          </div>
        </div>

        {/* Active items (post-revision) with copy-per-field */}
        <div className="space-y-3">
          {activeItems.length === 0 ? (
            <p className="text-xs text-ink-muted">
              Nenhum item ativo neste pedido.
            </p>
          ) : (
            activeItems.map((item) => (
              <div
                key={item.id}
                className="space-y-2 rounded-lg border border-brand-200 bg-surface/60 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-ink">
                    {item.nameSnapshot}
                  </p>
                  <CopyFieldButton
                    value={item.nameSnapshot}
                    label={`nome de ${item.nameSnapshot}`}
                    copiedKey={copiedKey}
                    fieldKey={`item-name-${item.id}`}
                    onCopy={handleCopy}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                  <div className="flex items-center justify-between gap-1 rounded border border-brand-100 bg-white p-2">
                    <div className="min-w-0">
                      <span className="block text-ink-muted">Cód. Trier</span>
                      <span className="block truncate font-mono font-semibold text-ink">
                        {item.trierCodeSnapshot ?? "—"}
                      </span>
                    </div>
                    {item.trierCodeSnapshot && (
                      <CopyFieldButton
                        value={item.trierCodeSnapshot}
                        label={`código Trier de ${item.nameSnapshot}`}
                        copiedKey={copiedKey}
                        fieldKey={`item-trier-${item.id}`}
                        onCopy={handleCopy}
                      />
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-1 rounded border border-brand-100 bg-white p-2">
                    <div className="min-w-0">
                      <span className="block text-ink-muted">EAN</span>
                      <span className="block truncate font-mono font-semibold text-ink">
                        {item.eanSnapshot ?? "—"}
                      </span>
                    </div>
                    {item.eanSnapshot && (
                      <CopyFieldButton
                        value={item.eanSnapshot}
                        label={`EAN de ${item.nameSnapshot}`}
                        copiedKey={copiedKey}
                        fieldKey={`item-ean-${item.id}`}
                        onCopy={handleCopy}
                      />
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-1 rounded border border-brand-100 bg-white p-2">
                    <div className="min-w-0">
                      <span className="block text-ink-muted">Qtd. atual</span>
                      <span className="block font-bold text-ink">
                        {item.quantity}
                      </span>
                    </div>
                    <CopyFieldButton
                      value={String(item.quantity)}
                      label={`quantidade de ${item.nameSnapshot}`}
                      copiedKey={copiedKey}
                      fieldKey={`item-qty-${item.id}`}
                      onCopy={handleCopy}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-1 rounded border border-brand-100 bg-white p-2">
                    <div className="min-w-0">
                      <span className="block text-ink-muted">Unitário</span>
                      <span className="block font-semibold text-ink">
                        {formatBrl(cents(item.unitPriceCents))}
                      </span>
                    </div>
                    <CopyFieldButton
                      value={formatBrl(cents(item.unitPriceCents))}
                      label={`preço unitário de ${item.nameSnapshot}`}
                      copiedKey={copiedKey}
                      fieldKey={`item-price-${item.id}`}
                      onCopy={handleCopy}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-1 rounded border border-brand-100 bg-white p-2">
                    <div className="min-w-0">
                      <span className="block text-ink-muted">Desconto</span>
                      <span className="block font-semibold text-ink">
                        {formatBrl(cents(0))}
                      </span>
                    </div>
                    <CopyFieldButton
                      value={formatBrl(cents(0))}
                      label={`desconto de ${item.nameSnapshot}`}
                      copiedKey={copiedKey}
                      fieldKey={`item-disc-${item.id}`}
                      onCopy={handleCopy}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-1 rounded border border-brand-100 bg-white p-2">
                    <div className="min-w-0">
                      <span className="block text-ink-muted">Subtotal</span>
                      <span className="block font-bold text-brand-800">
                        {formatBrl(cents(item.lineTotalCents))}
                      </span>
                    </div>
                    <CopyFieldButton
                      value={formatBrl(cents(item.lineTotalCents))}
                      label={`subtotal de ${item.nameSnapshot}`}
                      copiedKey={copiedKey}
                      fieldKey={`item-sub-${item.id}`}
                      onCopy={handleCopy}
                    />
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Revert fiscal status dialog */}
      <Dialog
        open={revertOpen}
        onClose={() => setRevertOpen(false)}
        title={
          order.fiscalStatus === "invoiced"
            ? "Voltar para Lançado no Trier"
            : "Voltar para Fiscal pendente"
        }
      >
        <form onSubmit={handleRevertFiscal} className="space-y-4 text-sm">
          <p className="text-ink">
            Informe o motivo da correção. Esta ação será registrada na
            auditoria do pedido.
          </p>
          <FormField
            id="fiscal-revert-reason"
            label="Motivo obrigatório *"
            hint="Mínimo 3 caracteres."
          >
            <Textarea
              id="fiscal-revert-reason"
              rows={3}
              required
              minLength={3}
              maxLength={200}
              value={revertReason}
              onChange={(e) => setRevertReason(e.target.value)}
              placeholder="Ex.: número da NF digitado incorretamente"
            />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setRevertOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              variant="danger"
              className="min-h-[44px]"
              disabled={isPending || revertReason.trim().length < 3}
            >
              {isPending ? "Revertendo..." : "Confirmar volta"}
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
