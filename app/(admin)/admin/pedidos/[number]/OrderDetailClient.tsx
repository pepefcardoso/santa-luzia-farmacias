"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  FormField,
  Input,
  Select,
  Textarea,
  Toast,
  type BadgeTone,
} from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import { formatDeliverySlotLabel } from "@/modules/fulfillment/dto";
import type { InsufficientStockItem } from "@/modules/inventory/dto";
import {
  DELIVERY_NOTE_MAX_LENGTH,
  FISCAL_STATUS_LABELS_PT,
  formatDistancePt,
  formatFullDeliveryAddress,
  FULFILLMENT_TYPE_LABELS_PT,
  ORDER_REASON_CODES,
  ORDER_REASON_LABELS_PT,
  ORDER_STATUS_LABELS_PT,
  PAYMENT_MODE_LABELS_PT,
  STORE_PAYMENT_METHOD_LABELS_PT,
  STORE_PAYMENT_METHODS,
  type OrderReasonCode,
  type OrderSlaLevel,
  type StaffOrderDetailDto,
  type StorePaymentMethod,
} from "@/modules/orders/dto";
import type { OrderPaymentsPanelDto } from "@/modules/payments/dto";
import {
  buildWhatsAppPaymentLinkAction,
  cancelOrderAction,
  completeOrderAction,
  confirmOrderAction,
  getAvailableSlotsForRescheduleAction,
  markOutForDeliveryAction,
  markReadyAction,
  recordDeliveryAttemptFailedAction,
  rejectOrderAction,
  reopenOrderAction,
  rescheduleDeliveryAction,
  resendPaymentLinkEmailAction,
  reviseOrderAction,
  startPreparingAction,
} from "../actions";
import { OrderPaymentsPanel } from "./OrderPaymentsPanel";
import { TrierFiscalPanel } from "./TrierFiscalPanel";

type ActiveModal =
  | null
  | "confirm"
  | "revise"
  | "revise_and_confirm"
  | "reject"
  | "ready"
  | "out_for_delivery"
  | "attempt_failed"
  | "reschedule"
  | "complete"
  | "cancel"
  | "reopen";

function slaTone(level: OrderSlaLevel): BadgeTone {
  if (level === "breached") return "danger";
  if (level === "warning") return "warning";
  if (level === "ok") return "brand";
  return "neutral";
}

function parseBrlInputToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/[^\d.,]/g, "");
  if (!cleaned) return null;
  // Support "25,00" or "25.00" or "1.250,50"
  let normalized = cleaned;
  if (cleaned.includes(",")) {
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  const reais = Number(match[1]);
  const centPart = (match[2] ?? "").padEnd(2, "0");
  const cents = reais * 100 + Number(centPart);
  return Number.isSafeInteger(cents) ? cents : null;
}

function formatCentsForInput(cents: number): string {
  const reais = Math.floor(cents / 100);
  const rem = Math.abs(cents % 100);
  return `${reais},${String(rem).padStart(2, "0")}`;
}

function formatCents(value: number): string {
  return formatBrl(cents(value));
}

function formatDateTimeSP(date: Date): string {
  return formatDateTimeBr(date);
}

export function OrderDetailClient({
  order,
  paymentsPanel,
}: {
  order: StaffOrderDetailDto;
  paymentsPanel?: OrderPaymentsPanelDto | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [insufficientItems, setInsufficientItems] = useState<
    InsufficientStockItem[]
  >([]);

  // Draft item quantity overrides keyed by order revision (resets automatically on refresh)
  const [draftState, setDraftState] = useState<{
    revision: number;
    overrides: Record<string, number>;
  }>({ revision: order.revision, overrides: {} });

  const draftQty = useMemo(() => {
    const activeOverrides =
      draftState.revision === order.revision ? draftState.overrides : {};
    return Object.fromEntries(
      order.items.map((i) => [i.id, activeOverrides[i.id] ?? i.quantity]),
    );
  }, [order.items, order.revision, draftState]);

  const setItemDraftQty = (itemId: string, qty: number) => {
    setDraftState((prev) => ({
      revision: order.revision,
      overrides: {
        ...(prev.revision === order.revision ? prev.overrides : {}),
        [itemId]: qty,
      },
    }));
  };

  const resetDraftQty = () => {
    setDraftState({ revision: order.revision, overrides: {} });
  };

  // Modal form states
  const [reasonCode, setReasonCode] = useState<OrderReasonCode>("out_of_stock");
  const [reasonNote, setReasonNote] = useState("");
  const [returnStock, setReturnStock] = useState(true);
  const [paymentMethod, setPaymentMethod] =
    useState<StorePaymentMethod>("pix");
  const [amountInput, setAmountInput] = useState(() =>
    formatCentsForInput(order.totalCents),
  );
  const [dispatchNote, setDispatchNote] = useState("");
  const [attemptNote, setAttemptNote] = useState("");
  const [rescheduleSlots, setRescheduleSlots] = useState<
    Array<{
      date: string;
      starts: string;
      ends: string;
      remainingCapacity: number;
    }>
  >([]);
  const [loadingRescheduleSlots, setLoadingRescheduleSlots] = useState(false);
  const [selectedSlotKey, setSelectedSlotKey] = useState("");

  const adjustments = useMemo(() => {
    return order.items
      .filter((item) => {
        const next = draftQty[item.id] ?? item.quantity;
        return next < item.quantity;
      })
      .map((item) => ({
        itemId: item.id,
        nameSnapshot: item.nameSnapshot,
        before: item.quantity,
        newQuantity: draftQty[item.id] ?? item.quantity,
      }));
  }, [order.items, draftQty]);

  const draftTotalCents = useMemo(() => {
    const subtotal = order.items.reduce(
      (sum, item) => sum + item.unitPriceCents * (draftQty[item.id] ?? item.quantity),
      0,
    );
    return subtotal + order.shippingCents - order.discountCents;
  }, [order.items, order.shippingCents, order.discountCents, draftQty]);

  const allItemsZeroed = useMemo(
    () =>
      order.items.every((item) => (draftQty[item.id] ?? item.quantity) === 0),
    [order.items, draftQty],
  );

  const productNameById = useMemo(
    () => new Map(order.items.map((i) => [i.productId, i.nameSnapshot])),
    [order.items],
  );

  const timelineEntries = useMemo(() => {
    const entries: Array<{
      key: string;
      createdAt: string;
      title: string;
      subtitle: string;
      details?: string[];
      kind: "status" | "revision";
    }> = [];

    for (const h of order.history) {
      if (h.entryKind === "delivery_attempt_failed") {
        entries.push({
          key: `h-${h.id}`,
          createdAt: h.createdAt,
          title: `Tentativa de entrega #${h.attemptNumber ?? 1} não concluída`,
          subtitle: `Por ${h.actorName} (mantido em Saiu para entrega)`,
          details: h.note ? [`Observação: ${h.note}`] : undefined,
          kind: "status",
        });
        continue;
      }
      const fromLabel = h.fromStatus
        ? ORDER_STATUS_LABELS_PT[h.fromStatus]
        : "Criação";
      const toLabel = ORDER_STATUS_LABELS_PT[h.toStatus];
      entries.push({
        key: `h-${h.id}`,
        createdAt: h.createdAt,
        title: `${fromLabel} → ${toLabel}`,
        subtitle: `Por ${h.actorName}`,
        details: h.note ? [`Observação: ${h.note}`] : undefined,
        kind: "status",
      });
    }

    for (const rv of order.revisions) {
      const diffDetails = rv.itemDiffs.map(
        (d) => `${d.nameSnapshot}: ${d.qtyBefore} → ${d.qtyAfter}`,
      );
      diffDetails.push(
        `Total: ${formatCents(rv.totalBeforeCents)} → ${formatCents(rv.totalAfterCents)}`,
      );
      entries.push({
        key: `r-${rv.id}`,
        createdAt: rv.createdAt,
        title: `Revisão #${rv.revisionNo} (${rv.reason})`,
        subtitle: `Por ${rv.actorName}`,
        details: diffDetails,
        kind: "revision",
      });
    }

    entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return entries;
  }, [order.history, order.revisions]);

  function handleActionError(error: {
    code: string;
    message: string;
    insufficientItems?: InsufficientStockItem[];
  }) {
    if (error.code === "StaleTransition") {
      setConflictMessage(error.message);
      setActiveModal(null);
      return;
    }
    if (error.code === "InsufficientStock" && error.insufficientItems?.length) {
      setInsufficientItems(error.insufficientItems);
      setFeedback({ tone: "danger", message: error.message });
      return;
    }
    setFeedback({ tone: "danger", message: error.message });
  }

  function clearAlerts() {
    setFeedback(null);
    setConflictMessage(null);
    setInsufficientItems([]);
  }

  const handleConfirm = () => {
    clearAlerts();
    startTransition(async () => {
      const res = await confirmOrderAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setFeedback({
        tone: "brand",
        message: "Pedido confirmado e estoque reservado.",
      });
      router.refresh();
    });
  };

  const handleRevise = (confirmAfter: boolean) => {
    clearAlerts();
    if (adjustments.length === 0) {
      setFeedback({
        tone: "danger",
        message: "Reduza ao menos um item antes de salvar o ajuste.",
      });
      return;
    }
    startTransition(async () => {
      const res = await reviseOrderAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
        reasonCode,
        note: reasonNote.trim() || undefined,
        adjustments: adjustments.map((a) => ({
          itemId: a.itemId,
          newQuantity: a.newQuantity,
        })),
        confirmAfter,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        if (confirmAfter && res.error.code === "InsufficientStock") {
          router.refresh();
        }
        return;
      }
      setActiveModal(null);
      setReasonNote("");
      setFeedback({
        tone: "brand",
        message: confirmAfter
          ? "Pedido ajustado, confirmado e estoque reservado."
          : "Ajuste salvo e cliente notificado.",
      });
      router.refresh();
    });
  };

  const handleReject = () => {
    clearAlerts();
    startTransition(async () => {
      const res = await rejectOrderAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
        reasonCode,
        note: reasonNote.trim() || undefined,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setReasonNote("");
      setFeedback({ tone: "brand", message: "Pedido recusado." });
      router.refresh();
    });
  };

  const handleStartPreparing = () => {
    clearAlerts();
    startTransition(async () => {
      const res = await startPreparingAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setFeedback({ tone: "brand", message: "Separação iniciada." });
      router.refresh();
    });
  };

  const handleMarkReady = () => {
    clearAlerts();
    startTransition(async () => {
      const res = await markReadyAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      const hasShortfall = res.value.shortfall.length > 0;
      setFeedback({
        tone: "brand",
        message: hasShortfall
          ? "Pedido marcado como pronto, com aviso de divergência de saldo na baixa."
          : "Pedido marcado como pronto e estoque baixado.",
      });
      router.refresh();
    });
  };

  const handleMarkOutForDelivery = () => {
    clearAlerts();
    startTransition(async () => {
      const res = await markOutForDeliveryAction({
        orderId: order.id,
        orderNumber: order.number,
        expectedStatus: order.status,
        expectedRevision: order.revision,
        dispatchNote: dispatchNote.trim() || undefined,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setDispatchNote("");
      const hasShortfall = res.value.shortfall.length > 0;
      setFeedback({
        tone: "brand",
        message: hasShortfall
          ? "Pedido despachado para entrega, com aviso de divergência de saldo na baixa."
          : "Pedido despachado para entrega e estoque baixado.",
      });
      router.refresh();
    });
  };

  const handleRecordAttemptFailed = () => {
    clearAlerts();
    startTransition(async () => {
      const res = await recordDeliveryAttemptFailedAction({
        orderId: order.id,
        orderNumber: order.number,
        expectedStatus: order.status,
        expectedRevision: order.revision,
        note: attemptNote,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setAttemptNote("");
      setFeedback({
        tone: "brand",
        message: `Tentativa #${res.value.attemptCount} registrada. O pedido segue em "Saiu para entrega".`,
      });
      router.refresh();
    });
  };

  const openRescheduleModal = () => {
    clearAlerts();
    setSelectedSlotKey("");
    setRescheduleSlots([]);
    setLoadingRescheduleSlots(true);
    setActiveModal("reschedule");
    startTransition(async () => {
      const res = await getAvailableSlotsForRescheduleAction({
        unitId: order.unitId,
      });
      setLoadingRescheduleSlots(false);
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setRescheduleSlots(res.value.slots);
      if (res.value.slots.length > 0) {
        const first = res.value.slots[0]!;
        setSelectedSlotKey(`${first.date}|${first.starts}|${first.ends}`);
      }
    });
  };

  const handleReschedule = () => {
    if (!selectedSlotKey) return;
    const [slotDate, starts, ends] = selectedSlotKey.split("|");
    if (!slotDate || !starts || !ends) return;
    clearAlerts();
    startTransition(async () => {
      const res = await rescheduleDeliveryAction({
        orderId: order.id,
        orderNumber: order.number,
        expectedStatus: order.status,
        expectedRevision: order.revision,
        slotDate,
        starts,
        ends,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setFeedback({
        tone: "brand",
        message: "Janela de entrega reagendada e cliente notificado por e-mail.",
      });
      router.refresh();
    });
  };

  const handleComplete = () => {
    clearAlerts();
    const needsStorePayment =
      order.paymentMode === "pay_at_store" && !order.storePaymentRecordedAt;
    let amountCents: number | undefined;
    if (needsStorePayment) {
      const parsedCents = parseBrlInputToCents(amountInput);
      if (parsedCents === null || parsedCents < order.totalCents) {
        setFeedback({
          tone: "danger",
          message: `Informe um valor recebido válido (mínimo ${formatCents(order.totalCents)}).`,
        });
        return;
      }
      amountCents = parsedCents;
    }

    startTransition(async () => {
      const res = await completeOrderAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
        paymentMethod: needsStorePayment ? paymentMethod : undefined,
        amountCents,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setFeedback({
        tone: "brand",
        message: "Recebimento registrado e pedido concluído.",
      });
      router.refresh();
    });
  };

  const handleCancel = () => {
    clearAlerts();
    const isCommitted =
      order.status === "READY" || order.status === "OUT_FOR_DELIVERY";
    startTransition(async () => {
      const res = await cancelOrderAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
        reasonCode,
        note: reasonNote.trim() || undefined,
        returnStock: isCommitted ? returnStock : undefined,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setReasonNote("");
      setFeedback({ tone: "brand", message: "Pedido cancelado." });
      router.refresh();
    });
  };

  const handleReopen = () => {
    clearAlerts();
    startTransition(async () => {
      const res = await reopenOrderAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
      });
      if (isErr(res)) {
        handleActionError(res.error);
        return;
      }
      setActiveModal(null);
      setFeedback({
        tone: "brand",
        message: "Pedido expirado reaberto para confirmação.",
      });
      router.refresh();
    });
  };

  const { allowedActions } = order;
  const activeItems = order.items.filter((i) => i.quantity > 0);
  const needsStorePayment =
    order.paymentMode === "pay_at_store" && !order.storePaymentRecordedAt;

  return (
    <div className="space-y-6">
      {/* Header & permitted actions */}
      <div className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/admin/pedidos"
            className="inline-flex min-h-[44px] items-center text-sm font-semibold text-brand-700 hover:underline"
          >
            ← Voltar à fila de pedidos
          </Link>
          <div className="flex flex-wrap gap-2">
            {order.fulfillmentType === "delivery" && (
              <Link
                href={`/admin/pedidos/${order.number}/entrega`}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-700 bg-brand-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-brand-800"
              >
                Ficha de entrega
              </Link>
            )}
            <Link
              href={`/admin/pedidos/${order.number}/separacao`}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink hover:bg-brand-50"
            >
              Imprimir separação
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-2xl font-bold text-ink">
                Pedido {order.number}
              </h1>
              <Badge tone="brand">{order.statusLabel}</Badge>
              <Badge tone={slaTone(order.sla.level)}>{order.sla.label}</Badge>
            </div>
            <p className="mt-1 text-sm text-ink-muted">
              {order.unitName} · Criado em{" "}
              {formatDateTimeSP(new Date(order.createdAt))} · Revisão #
              {order.revision}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-ink-muted">Total do pedido</p>
            <p className="font-display text-2xl font-bold text-brand-800">
              {formatCents(order.totalCents)}
            </p>
          </div>
        </div>

        {/* Action buttons strictly from server-computed allowedActions */}
        <div className="flex flex-wrap gap-2 border-t border-brand-100 pt-4">
          {allowedActions.canConfirm && (
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setActiveModal("confirm");
              }}
            >
              Confirmar
            </Button>
          )}
          {allowedActions.canAdjustAndConfirm && adjustments.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={isPending || allItemsZeroed}
              onClick={() => {
                clearAlerts();
                setActiveModal("revise_and_confirm");
              }}
            >
              Ajustar e confirmar
            </Button>
          )}
          {allowedActions.canRevise && adjustments.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={isPending || allItemsZeroed}
              onClick={() => {
                clearAlerts();
                setActiveModal("revise");
              }}
            >
              Salvar ajuste
            </Button>
          )}
          {allowedActions.canStartPreparing && (
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleStartPreparing}
            >
              Iniciar separação
            </Button>
          )}
          {allowedActions.canMarkReady && (
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setActiveModal("ready");
              }}
            >
              Pronto
            </Button>
          )}
          {allowedActions.canMarkOutForDelivery && (
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setDispatchNote("");
                setActiveModal("out_for_delivery");
              }}
            >
              Saiu para entrega
            </Button>
          )}
          {allowedActions.canRecordDeliveryAttemptFailed && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setAttemptNote("");
                setActiveModal("attempt_failed");
              }}
            >
              Entrega não concluída
            </Button>
          )}
          {allowedActions.canRescheduleDelivery && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={openRescheduleModal}
            >
              Reagendar janela
            </Button>
          )}
          {allowedActions.canComplete && (
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setAmountInput(formatCentsForInput(order.totalCents));
                setActiveModal("complete");
              }}
            >
              Concluir
            </Button>
          )}
          {allowedActions.canReject && (
            <Button
              type="button"
              variant="danger"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setActiveModal("reject");
              }}
            >
              Recusar
            </Button>
          )}
          {allowedActions.canCancel && (
            <Button
              type="button"
              variant="danger"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setActiveModal("cancel");
              }}
            >
              Cancelar
            </Button>
          )}
          {allowedActions.canReopen && (
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => {
                clearAlerts();
                setActiveModal("reopen");
              }}
            >
              Reabrir expirado
            </Button>
          )}
          {allowedActions.canResendPaymentLink && (
            <>
              <Button
                type="button"
                variant="secondary"
                className="min-h-[44px]"
                disabled={isPending}
                onClick={() => {
                  clearAlerts();
                  startTransition(async () => {
                    const res = await resendPaymentLinkEmailAction({
                      orderId: order.id,
                      orderNumber: order.number,
                      unitId: order.unitId,
                    });
                    if (isErr(res)) {
                      handleActionError(res.error);
                      return;
                    }
                    setFeedback({
                      tone: "brand",
                      message:
                        "Novo link de pagamento enfileirado para envio por e-mail.",
                    });
                    router.refresh();
                  });
                }}
              >
                Reenviar link (e-mail)
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="min-h-[44px]"
                disabled={isPending}
                onClick={() => {
                  clearAlerts();
                  startTransition(async () => {
                    const res = await buildWhatsAppPaymentLinkAction({
                      orderId: order.id,
                      orderNumber: order.number,
                      unitId: order.unitId,
                    });
                    if (isErr(res)) {
                      handleActionError(res.error);
                      return;
                    }
                    window.open(
                      res.value.url,
                      "_blank",
                      "noopener,noreferrer",
                    );
                    setFeedback({
                      tone: "brand",
                      message:
                        "Link de pagamento para WhatsApp gerado e auditado.",
                    });
                  });
                }}
              >
                Enviar no WhatsApp
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Conflict alert (AC-4) */}
      {conflictMessage && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent-700 bg-accent-50 p-4 text-sm text-accent-900"
        >
          <p className="font-semibold">{conflictMessage}</p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="min-h-[44px]"
            onClick={() => {
              setConflictMessage(null);
              router.refresh();
            }}
          >
            Recarregar pedido
          </Button>
        </div>
      )}

      {feedback && <Toast tone={feedback.tone} message={feedback.message} />}

      {/* Insufficient stock item-by-item breakdown (AC-7) */}
      {insufficientItems.length > 0 && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-accent-700 bg-accent-50 p-4 text-sm text-accent-900"
        >
          <p className="font-semibold">
            Falta de saldo para confirmar o pedido (nada foi alterado):
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {insufficientItems.map((short) => (
              <li key={short.productId}>
                <strong>
                  {productNameById.get(short.productId) ?? short.productId}
                </strong>
                : solicitado {short.requested}, disponível {short.available}
              </li>
            ))}
          </ul>
          <p className="text-xs">
            Reduza as quantidades abaixo e clique em{" "}
            <strong>Ajustar e confirmar</strong> ou recuse o pedido.
          </p>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Left 2 columns: Items + Timeline */}
        <div className="space-y-6 lg:col-span-2">
          <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-ink">
                Itens do pedido
              </h2>
              {allowedActions.canRevise && (
                <span className="text-xs text-ink-muted">
                  Ajuste permitido (somente redução)
                </span>
              )}
            </div>

            {allItemsZeroed && allowedActions.canRevise && (
              <p
                role="alert"
                className="mt-3 rounded-lg bg-accent-50 p-3 text-xs font-semibold text-accent-900"
              >
                Não é possível zerar todos os itens. Use Recusar ou Cancelar.
              </p>
            )}

            <ul className="mt-4 divide-y divide-brand-100">
              {order.items.map((item) => {
                const currentDraft = draftQty[item.id] ?? item.quantity;
                const isModified = currentDraft !== item.quantity;
                return (
                  <li key={item.id} className="py-4 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-semibold text-ink">
                          {item.nameSnapshot}
                        </p>
                        <p className="text-xs text-ink-muted">
                          EAN: {item.eanSnapshot ?? "—"} · Unitário:{" "}
                          {formatCents(item.unitPriceCents)}
                        </p>
                        {item.quantity !== item.originalQuantity && (
                          <p className="text-xs font-medium text-accent-700">
                            Quantidade original: {item.originalQuantity} → atual:{" "}
                            {item.quantity}
                            {item.unavailableReason
                              ? ` (${
                                  ORDER_REASON_LABELS_PT[
                                    item.unavailableReason as OrderReasonCode
                                  ] ?? item.unavailableReason
                                })`
                              : ""}
                          </p>
                        )}
                      </div>

                      <div className="text-right">
                        <p className="font-display text-sm font-bold text-ink">
                          {formatCents(item.unitPriceCents * currentDraft)}
                        </p>
                        <p className="text-xs text-ink-muted">
                          Qtd.: {currentDraft}
                          {isModified ? ` (era ${item.quantity})` : ""}
                        </p>
                      </div>
                    </div>

                    {allowedActions.canRevise && item.quantity > 0 && (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="min-h-[44px] min-w-[44px]"
                          aria-label={`Reduzir quantidade de ${item.nameSnapshot}`}
                          disabled={currentDraft <= 0 || isPending}
                          onClick={() =>
                            setItemDraftQty(
                              item.id,
                              Math.max(0, currentDraft - 1),
                            )
                          }
                        >
                          −
                        </Button>
                        <span className="min-w-[2rem] text-center text-sm font-bold text-ink">
                          {currentDraft}
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="min-h-[44px] min-w-[44px]"
                          aria-label={`Restaurar quantidade de ${item.nameSnapshot}`}
                          disabled={currentDraft >= item.quantity || isPending}
                          onClick={() =>
                            setItemDraftQty(
                              item.id,
                              Math.min(item.quantity, currentDraft + 1),
                            )
                          }
                        >
                          +
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="min-h-[44px]"
                          disabled={currentDraft === 0 || isPending}
                          onClick={() => setItemDraftQty(item.id, 0)}
                        >
                          Marcar indisponível
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            {adjustments.length > 0 && allowedActions.canRevise && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-200 bg-brand-50 p-3 text-sm">
                <p className="text-ink">
                  Novo total estimado:{" "}
                  <strong>{formatCents(draftTotalCents)}</strong> (
                  {adjustments.length}{" "}
                  {adjustments.length === 1 ? "item reduzido" : "itens reduzidos"}
                  )
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-[44px]"
                    onClick={resetDraftQty}
                  >
                    Descartar
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="min-h-[44px]"
                    disabled={allItemsZeroed || isPending}
                    onClick={() => setActiveModal("revise")}
                  >
                    Salvar ajuste
                  </Button>
                  {allowedActions.canAdjustAndConfirm && (
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-[44px]"
                      disabled={allItemsZeroed || isPending}
                      onClick={() => setActiveModal("revise_and_confirm")}
                    >
                      Ajustar e confirmar
                    </Button>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Trier Launch & Fiscal Track Panel (F3a-05) */}
          <TrierFiscalPanel order={order} />

          {/* Online Payments & Refunds Panel (F3b-05) */}
          {paymentsPanel &&
            (order.paymentMode === "online" ||
              paymentsPanel.payments.length > 0 ||
              paymentsPanel.refunds.length > 0) && (
              <OrderPaymentsPanel
                orderId={order.id}
                orderNumber={order.number}
                unitId={order.unitId}
                panel={paymentsPanel}
              />
            )}

          {/* Timeline (History + Revisions) */}
          <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <h2 className="font-display text-lg font-bold text-ink">
              Linha do tempo
            </h2>
            <ol className="mt-4 space-y-4">
              {timelineEntries.map((entry) => (
                <li
                  key={entry.key}
                  className="border-l-2 border-brand-200 pl-4"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-semibold text-ink">
                      {entry.title}
                    </p>
                    <time className="text-xs text-ink-muted">
                      {formatDateTimeSP(new Date(entry.createdAt))}
                    </time>
                  </div>
                  <p className="text-xs text-ink-muted">{entry.subtitle}</p>
                  {entry.details && entry.details.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-xs text-ink">
                      {entry.details.map((line, idx) => (
                        <li key={idx}>{line}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          </section>
        </div>

        {/* Right column: Totals, Contact, Note, Fiscal placeholder */}
        <div className="space-y-6">
          <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <h2 className="font-display text-base font-bold text-ink">
              Resumo e totais
            </h2>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between">
                <dt className="text-ink-muted">Modalidade</dt>
                <dd className="font-semibold text-ink">
                  {FULFILLMENT_TYPE_LABELS_PT[order.fulfillmentType]}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-muted">Pagamento</dt>
                <dd className="font-semibold text-ink">
                  {PAYMENT_MODE_LABELS_PT[order.paymentMode]}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-muted">Subtotal</dt>
                <dd className="text-ink">{formatCents(order.subtotalCents)}</dd>
              </div>
              {order.discountCents > 0 && (
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Desconto</dt>
                  <dd className="text-ink">
                    −{formatCents(order.discountCents)}
                  </dd>
                </div>
              )}
              {order.shippingCents > 0 && (
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Frete</dt>
                  <dd className="text-ink">
                    {formatCents(order.shippingCents)}
                  </dd>
                </div>
              )}
              <div className="flex justify-between border-t border-brand-100 pt-2 text-base font-bold">
                <dt className="text-ink">Total</dt>
                <dd className="text-brand-800">
                  {formatCents(order.totalCents)}
                </dd>
              </div>
              {order.storePaymentRecordedAt && (
                <div className="mt-2 rounded-lg bg-brand-50 p-2.5 text-xs text-ink">
                  <p className="font-semibold">Recebimento registrado na loja</p>
                  <p>
                    {STORE_PAYMENT_METHOD_LABELS_PT[
                      order.storePaymentMethod ?? ""
                    ] ?? order.storePaymentMethod}{" "}
                    · {formatCents(order.storePaymentAmountCents ?? 0)}
                  </p>
                </div>
              )}
            </dl>
          </section>

          {order.fulfillmentType === "delivery" && (() => {
            const addr = formatFullDeliveryAddress(order.deliveryAddress);
            const dist = formatDistancePt(order.deliveryDistanceM);
            const slotLabel =
              order.deliverySlotStart && order.deliverySlotEnd
                ? formatDeliverySlotLabel(
                    order.deliverySlotStart,
                    order.deliverySlotEnd,
                  )
                : null;
            return (
              <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold text-ink">
                    Dados de entrega
                  </h2>
                  {order.deliveryApprox && (
                    <Badge tone="warning">Distância estimada</Badge>
                  )}
                </div>
                <dl className="mt-3 space-y-2 text-sm">
                  {slotLabel && (
                    <div>
                      <dt className="text-xs text-ink-muted">Janela</dt>
                      <dd className="font-semibold text-ink">{slotLabel}</dd>
                    </div>
                  )}
                  {addr && (
                    <div>
                      <dt className="text-xs text-ink-muted">Endereço</dt>
                      <dd className="font-semibold text-ink">{addr.line1}</dd>
                      {addr.line2 && (
                        <dd className="text-xs text-ink-muted">{addr.line2}</dd>
                      )}
                      {addr.reference && (
                        <dd className="mt-1 text-xs text-ink">
                          <span className="font-semibold">Ref.:</span>{" "}
                          {addr.reference}
                        </dd>
                      )}
                    </div>
                  )}
                  <div className="flex justify-between">
                    <dt className="text-ink-muted">Distância</dt>
                    <dd className="font-semibold text-ink">{dist ?? "—"}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-ink-muted">Frete</dt>
                    <dd className="font-semibold text-ink">
                      {order.shippingCents === 0
                        ? "Grátis"
                        : formatCents(order.shippingCents)}
                    </dd>
                  </div>
                  {order.dispatchNote && (
                    <div>
                      <dt className="text-xs text-ink-muted">
                        Observação do despacho (equipe)
                      </dt>
                      <dd className="text-ink">{order.dispatchNote}</dd>
                    </div>
                  )}
                  {order.deliveryAttemptsCount > 0 && (
                    <div>
                      <dt className="text-xs text-ink-muted">
                        Tentativas falhas
                      </dt>
                      <dd className="font-semibold text-accent-900">
                        {order.deliveryAttemptsCount}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>
            );
          })()}

          <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <h2 className="font-display text-base font-bold text-ink">
              Contato do cliente
            </h2>
            <p className="mt-2 text-sm font-semibold text-ink">
              {order.contact.name}
            </p>
            <p className="mt-1 text-sm text-ink-muted">{order.contact.email}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a
                href={`tel:${order.contact.phone.replace(/[^\d+]/g, "")}`}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-200 bg-white px-3.5 py-2 text-sm font-semibold text-ink hover:bg-brand-50"
              >
                Ligar: {order.contact.phone}
              </a>
              {order.contact.whatsappNumber && (
                <a
                  href={`https://wa.me/${order.contact.whatsappNumber}?text=${encodeURIComponent(
                    `Olá! Aqui é da Santa Luzia Farmácias (${order.unitShortName}) sobre o pedido ${order.number}.`,
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center rounded-lg bg-brand-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-brand-800"
                >
                  WhatsApp
                </a>
              )}
            </div>
          </section>

          {order.customerNote && (
            <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
              <h2 className="font-display text-base font-bold text-ink">
                Observação do cliente
              </h2>
              <p className="mt-2 whitespace-pre-wrap text-sm text-ink">
                {order.customerNote}
              </p>
            </section>
          )}

          <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-ink">
                Status fiscal
              </h2>
              <Badge
                tone={
                  order.fiscalStatus === "not_entered" ? "warning" : "brand"
                }
              >
                {FISCAL_STATUS_LABELS_PT[order.fiscalStatus]}
              </Badge>
            </div>
            <p className="mt-2 text-xs text-ink-muted">
              {order.fiscalStatus === "invoiced"
                ? `NF ${order.trierInvoiceNumber ?? "—"} registrada (venda Trier ${order.trierSaleNumber ?? "—"}).`
                : order.fiscalStatus === "entered"
                  ? `Venda Trier ${order.trierSaleNumber ?? "—"} lançada. Aguardando emissão da NF.`
                  : "Use o painel Lançar no Trier para registrar venda e NF."}
            </p>
          </section>
        </div>
      </div>

      {/* Modal: Confirmar */}
      <Dialog
        open={activeModal === "confirm"}
        onClose={() => setActiveModal(null)}
        title={`Confirmar pedido ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          <p className="text-ink">
            Ao confirmar, o estoque dos {activeItems.length}{" "}
            {activeItems.length === 1 ? "item" : "itens"} será reservado para a
            unidade <strong>{order.unitShortName}</strong>.
          </p>
          <div className="rounded-lg bg-brand-50 p-3">
            <p>
              <strong>Modo de pagamento:</strong>{" "}
              {PAYMENT_MODE_LABELS_PT[order.paymentMode]} (
              {FULFILLMENT_TYPE_LABELS_PT[order.fulfillmentType]})
            </p>
            <p className="mt-1">
              <strong>Total:</strong> {formatCents(order.totalCents)}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleConfirm}
            >
              {isPending ? "Confirmando..." : "Confirmar e reservar estoque"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Ajustar / Ajustar e confirmar */}
      <Dialog
        open={activeModal === "revise" || activeModal === "revise_and_confirm"}
        onClose={() => setActiveModal(null)}
        title={
          activeModal === "revise_and_confirm"
            ? `Ajustar e confirmar ${order.number}`
            : `Salvar ajuste em ${order.number}`
        }
      >
        <div className="space-y-4 text-sm">
          <ul className="space-y-1 rounded-lg bg-brand-50 p-3 text-xs text-ink">
            {adjustments.map((a) => (
              <li key={a.itemId}>
                <strong>{a.nameSnapshot}</strong>: {a.before} → {a.newQuantity}
              </li>
            ))}
          </ul>

          <FormField id="revise-reason" label="Motivo do ajuste">
            <Select
              id="revise-reason"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as OrderReasonCode)}
            >
              {ORDER_REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {ORDER_REASON_LABELS_PT[code]}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField id="revise-note" label="Observação interna (opcional)">
            <Textarea
              id="revise-note"
              rows={2}
              maxLength={200}
              value={reasonNote}
              onChange={(e) => setReasonNote(e.target.value)}
            />
          </FormField>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={() => handleRevise(activeModal === "revise_and_confirm")}
            >
              {isPending
                ? "Salvando..."
                : activeModal === "revise_and_confirm"
                  ? "Confirmar ajuste e reservar"
                  : "Confirmar ajuste"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Recusar */}
      <Dialog
        open={activeModal === "reject"}
        onClose={() => setActiveModal(null)}
        title={`Recusar pedido ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          <FormField id="reject-reason" label="Motivo da recusa">
            <Select
              id="reject-reason"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as OrderReasonCode)}
            >
              {ORDER_REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {ORDER_REASON_LABELS_PT[code]}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField id="reject-note" label="Observação interna (opcional)">
            <Textarea
              id="reject-note"
              rows={2}
              maxLength={200}
              value={reasonNote}
              onChange={(e) => setReasonNote(e.target.value)}
            />
          </FormField>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              variant="danger"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleReject}
            >
              {isPending ? "Recusando..." : "Recusar pedido"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Pronto (resumo de quantidades finais antes de baixar estoque) */}
      <Dialog
        open={activeModal === "ready"}
        onClose={() => setActiveModal(null)}
        title={`Marcar ${order.number} como pronto`}
      >
        <div className="space-y-4 text-sm">
          <p className="text-ink">
            Confira as quantidades finais abaixo. Ao confirmar, o estoque físico
            será baixado e o cliente receberá o aviso de retirada.
          </p>
          <ul className="divide-y divide-brand-100 rounded-lg border border-brand-200 p-3 text-xs">
            {activeItems.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between py-1.5 first:pt-0 last:pb-0"
              >
                <span className="font-medium text-ink">
                  {item.nameSnapshot}
                </span>
                <strong className="text-ink">× {item.quantity}</strong>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleMarkReady}
            >
              {isPending ? "Baixando estoque..." : "Confirmar pronto e baixar"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Concluir (com registro de recebimento em pay_at_store) */}
      <Dialog
        open={activeModal === "complete"}
        onClose={() => setActiveModal(null)}
        title={`Concluir pedido ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          {needsStorePayment ? (
            <>
              <p className="text-ink">
                Registre o recebimento na loja para concluir a retirada. Total
                do pedido: <strong>{formatCents(order.totalCents)}</strong>.
              </p>
              <FormField
                id="store-payment-method"
                label="Forma de pagamento recebida"
              >
                <Select
                  id="store-payment-method"
                  value={paymentMethod}
                  onChange={(e) =>
                    setPaymentMethod(e.target.value as StorePaymentMethod)
                  }
                >
                  {STORE_PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {STORE_PAYMENT_METHOD_LABELS_PT[m] ?? m}
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField
                id="store-payment-amount"
                label="Valor recebido (R$)"
              >
                <Input
                  id="store-payment-amount"
                  inputMode="decimal"
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                />
              </FormField>
            </>
          ) : (
            <p className="text-ink">
              Confirmar a entrega/retirada final do pedido{" "}
              <strong>{order.number}</strong>?
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleComplete}
            >
              {isPending ? "Concluindo..." : "Concluir pedido"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Cancelar */}
      <Dialog
        open={activeModal === "cancel"}
        onClose={() => setActiveModal(null)}
        title={`Cancelar pedido ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          <FormField id="cancel-reason" label="Motivo do cancelamento">
            <Select
              id="cancel-reason"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as OrderReasonCode)}
            >
              {ORDER_REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {ORDER_REASON_LABELS_PT[code]}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField id="cancel-note" label="Observação interna (opcional)">
            <Textarea
              id="cancel-note"
              rows={2}
              maxLength={200}
              value={reasonNote}
              onChange={(e) => setReasonNote(e.target.value)}
            />
          </FormField>

          {(order.status === "READY" ||
            order.status === "OUT_FOR_DELIVERY") && (
            <Checkbox
              id="cancel-return-stock"
              checked={returnStock}
              onChange={(e) => setReturnStock(e.target.checked)}
              label="Devolver itens separados ao estoque da unidade"
            />
          )}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              variant="danger"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleCancel}
            >
              {isPending ? "Cancelando..." : "Confirmar cancelamento"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Reabrir expirado */}
      <Dialog
        open={activeModal === "reopen"}
        onClose={() => setActiveModal(null)}
        title={`Reabrir pedido ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          <p className="text-ink">
            O pedido voltará para <strong>Aguardando confirmação</strong> para
            nova conferência e reserva de estoque.
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleReopen}
            >
              {isPending ? "Reabrindo..." : "Confirmar reabertura"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Saiu para entrega */}
      <Dialog
        open={activeModal === "out_for_delivery"}
        onClose={() => setActiveModal(null)}
        title={`Saiu para entrega — ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          <p className="text-ink">
            Ao confirmar, o estoque será baixado, o status mudará para{" "}
            <strong>Saiu para entrega</strong> e o cliente receberá um e-mail de
            aviso (sem a observação interna).
          </p>
          <FormField
            id="order-dispatch-note"
            label="Observação interna (opcional, máx. 100 caracteres)"
            hint="Ex.: nome ou telefone do motoboy. Visível apenas para a equipe."
          >
            <Input
              id="order-dispatch-note"
              value={dispatchNote}
              maxLength={DELIVERY_NOTE_MAX_LENGTH}
              onChange={(e) => setDispatchNote(e.target.value)}
              placeholder="Ex.: Motoboy João"
              className="min-h-[44px]"
            />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleMarkOutForDelivery}
            >
              {isPending ? "Despachando..." : "Confirmar saída"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Entrega não concluída */}
      <Dialog
        open={activeModal === "attempt_failed"}
        onClose={() => setActiveModal(null)}
        title={`Entrega não concluída — ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          <p className="text-ink">
            O pedido permanece em <strong>Saiu para entrega</strong>. A nota
            fica visível apenas para a equipe.
          </p>
          <FormField
            id="order-attempt-note"
            label="Motivo / observação da tentativa (obrigatório, máx. 100 caracteres)"
          >
            <Textarea
              id="order-attempt-note"
              value={attemptNote}
              maxLength={DELIVERY_NOTE_MAX_LENGTH}
              rows={3}
              onChange={(e) => setAttemptNote(e.target.value)}
              placeholder="Ex.: Portão fechado, sem resposta no telefone"
            />
          </FormField>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending || attemptNote.trim().length === 0}
              onClick={handleRecordAttemptFailed}
            >
              {isPending ? "Registrando..." : "Registrar tentativa"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Modal: Reagendar janela */}
      <Dialog
        open={activeModal === "reschedule"}
        onClose={() => setActiveModal(null)}
        title={`Reagendar janela — ${order.number}`}
      >
        <div className="space-y-4 text-sm">
          <p className="text-ink">
            Selecione uma nova janela disponível. A vaga anterior será liberada
            e o cliente será notificado por e-mail.
          </p>
          {loadingRescheduleSlots ? (
            <p className="text-ink-muted">Carregando janelas disponíveis...</p>
          ) : rescheduleSlots.length === 0 ? (
            <p className="text-accent-900">
              Nenhuma janela disponível nos próximos dias para esta unidade.
            </p>
          ) : (
            <FormField id="order-reschedule-slot" label="Nova janela">
              <Select
                id="order-reschedule-slot"
                value={selectedSlotKey}
                onChange={(e) => setSelectedSlotKey(e.target.value)}
                className="min-h-[44px]"
              >
                {rescheduleSlots.map((slot) => {
                  const key = `${slot.date}|${slot.starts}|${slot.ends}`;
                  const [y, m, d] = slot.date.split("-");
                  return (
                    <option key={key} value={key}>
                      {d}/{m}/{y} · {slot.starts}–{slot.ends} (
                      {slot.remainingCapacity}{" "}
                      {slot.remainingCapacity === 1 ? "vaga" : "vagas"})
                    </option>
                  );
                })}
              </Select>
            </FormField>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={() => setActiveModal(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={
                isPending || loadingRescheduleSlots || !selectedSlotKey
              }
              onClick={handleReschedule}
            >
              {isPending ? "Reagendando..." : "Confirmar reagendamento"}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
