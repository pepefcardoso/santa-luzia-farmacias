"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  Badge,
  Button,
  Dialog,
  FormField,
  Input,
  Select,
  Textarea,
  Toast,
} from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isErr } from "@/lib/result";
import {
  formatDeliverySlotLabel,
  type DeliveryScheduleViewMode,
  type DeliverySlotScheduleDto,
} from "@/modules/fulfillment/dto";
import {
  DELIVERY_NOTE_MAX_LENGTH,
  formatDistancePt,
  type StaffDeliveryOrderListItemDto,
  type StaffDeliveryOrdersListDto,
} from "@/modules/orders/dto";
import {
  completeOrderAction,
  getAvailableSlotsForRescheduleAction,
  markOutForDeliveryAction,
  recordDeliveryAttemptFailedAction,
  rescheduleDeliveryAction,
  startPreparingAction,
} from "../pedidos/actions";

interface UnitOption {
  id: string;
  shortName: string;
  name: string;
}

interface RescheduleSlotOption {
  date: string;
  starts: string;
  ends: string;
  capacity: number;
  bookedCount: number;
  remainingCapacity: number;
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

function formatYmdBr(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function buildPageHref(params: {
  view: DeliveryScheduleViewMode;
  date?: string;
  unitId: string;
}): string {
  const sp = new URLSearchParams();
  sp.set("view", params.view);
  if (params.date) sp.set("date", params.date);
  sp.set("unit", params.unitId);
  return `/admin/entregas?${sp.toString()}`;
}

export function DeliveriesPanelClient({
  schedule,
  orders,
  units,
  selectedUnitId,
}: {
  schedule: DeliverySlotScheduleDto;
  orders: StaffDeliveryOrdersListDto;
  units: UnitOption[];
  selectedUnitId: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);

  const [dispatchTarget, setDispatchTarget] =
    useState<StaffDeliveryOrderListItemDto | null>(null);
  const [dispatchNote, setDispatchNote] = useState("");

  const [attemptTarget, setAttemptTarget] =
    useState<StaffDeliveryOrderListItemDto | null>(null);
  const [attemptNote, setAttemptNote] = useState("");

  const [completeTarget, setCompleteTarget] =
    useState<StaffDeliveryOrderListItemDto | null>(null);

  const [rescheduleTarget, setRescheduleTarget] =
    useState<StaffDeliveryOrderListItemDto | null>(null);
  const [rescheduleSlots, setRescheduleSlots] = useState<RescheduleSlotOption[]>(
    [],
  );
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlotKey, setSelectedSlotKey] = useState("");

  const stepDays = schedule.view === "week" ? 7 : 1;
  const prevDate = shiftDateYmd(schedule.anchorDate, -stepDays);
  const nextDate = shiftDateYmd(schedule.anchorDate, stepDays);

  function openRescheduleModal(order: StaffDeliveryOrderListItemDto) {
    setFeedback(null);
    setRescheduleTarget(order);
    setSelectedSlotKey("");
    setRescheduleSlots([]);
    setLoadingSlots(true);
    startTransition(async () => {
      const res = await getAvailableSlotsForRescheduleAction({
        unitId: order.unitId,
      });
      setLoadingSlots(false);
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setRescheduleSlots(res.value.slots);
      if (res.value.slots.length > 0) {
        const first = res.value.slots[0]!;
        setSelectedSlotKey(`${first.date}|${first.starts}|${first.ends}`);
      }
    });
  }

  function handleStartPreparing(order: StaffDeliveryOrderListItemDto) {
    setFeedback(null);
    startTransition(async () => {
      const res = await startPreparingAction({
        orderId: order.id,
        orderNumber: order.number,
        unitId: order.unitId,
        expectedStatus: order.status,
        expectedRevision: order.revision,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setFeedback({
        tone: "brand",
        message: `Separação iniciada para o pedido ${order.number}.`,
      });
      router.refresh();
    });
  }

  function handleConfirmDispatch() {
    if (!dispatchTarget) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await markOutForDeliveryAction({
        orderId: dispatchTarget.id,
        orderNumber: dispatchTarget.number,
        expectedStatus: dispatchTarget.status,
        expectedRevision: dispatchTarget.revision,
        dispatchNote: dispatchNote.trim() || undefined,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      const num = dispatchTarget.number;
      setDispatchTarget(null);
      setDispatchNote("");
      setFeedback({
        tone: "brand",
        message: `Pedido ${num} marcado como "Saiu para entrega".`,
      });
      router.refresh();
    });
  }

  function handleConfirmAttemptFailed() {
    if (!attemptTarget) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await recordDeliveryAttemptFailedAction({
        orderId: attemptTarget.id,
        orderNumber: attemptTarget.number,
        expectedStatus: attemptTarget.status,
        expectedRevision: attemptTarget.revision,
        note: attemptNote,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      const num = attemptTarget.number;
      setAttemptTarget(null);
      setAttemptNote("");
      setFeedback({
        tone: "brand",
        message: `Tentativa #${res.value.attemptCount} registrada para o pedido ${num}. Status mantido em "Saiu para entrega".`,
      });
      router.refresh();
    });
  }

  function handleConfirmComplete() {
    if (!completeTarget) return;
    setFeedback(null);
    startTransition(async () => {
      const res = await completeOrderAction({
        orderId: completeTarget.id,
        orderNumber: completeTarget.number,
        unitId: completeTarget.unitId,
        expectedStatus: completeTarget.status,
        expectedRevision: completeTarget.revision,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      const num = completeTarget.number;
      setCompleteTarget(null);
      setFeedback({
        tone: "brand",
        message: `Entrega do pedido ${num} concluída.`,
      });
      router.refresh();
    });
  }

  function handleConfirmReschedule() {
    if (!rescheduleTarget || !selectedSlotKey) return;
    const [slotDate, starts, ends] = selectedSlotKey.split("|");
    if (!slotDate || !starts || !ends) return;

    setFeedback(null);
    startTransition(async () => {
      const res = await rescheduleDeliveryAction({
        orderId: rescheduleTarget.id,
        orderNumber: rescheduleTarget.number,
        expectedStatus: rescheduleTarget.status,
        expectedRevision: rescheduleTarget.revision,
        slotDate,
        starts,
        ends,
      });
      if (isErr(res)) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      const num = rescheduleTarget.number;
      setRescheduleTarget(null);
      setFeedback({
        tone: "brand",
        message: `Entrega do pedido ${num} reagendada para ${formatYmdBr(slotDate)} (${starts}–${ends}).`,
      });
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Operação de Entregas
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Agenda por janela, despacho e acompanhamento de entregas da unidade.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {units.length > 1 && (
            <div className="min-w-[180px]">
              <label htmlFor="deliveries-unit-filter" className="sr-only">
                Filtrar por unidade
              </label>
              <Select
                id="deliveries-unit-filter"
                value={selectedUnitId}
                onChange={(e) => {
                  router.push(
                    buildPageHref({
                      view: schedule.view,
                      date: schedule.anchorDate,
                      unitId: e.target.value,
                    }),
                  );
                }}
                className="min-h-[44px]"
              >
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.shortName}
                  </option>
                ))}
              </Select>
            </div>
          )}

          <div
            role="group"
            aria-label="Modo de visualização da agenda"
            className="inline-flex rounded-lg border border-brand-200 bg-brand-50 p-0.5"
          >
            <Link
              href={buildPageHref({
                view: "day",
                date: schedule.anchorDate,
                unitId: selectedUnitId,
              })}
              className={`inline-flex min-h-[44px] items-center rounded-md px-3.5 text-sm font-semibold ${
                schedule.view === "day"
                  ? "bg-brand-700 text-white"
                  : "text-ink hover:bg-white"
              }`}
            >
              Dia
            </Link>
            <Link
              href={buildPageHref({
                view: "week",
                date: schedule.anchorDate,
                unitId: selectedUnitId,
              })}
              className={`inline-flex min-h-[44px] items-center rounded-md px-3.5 text-sm font-semibold ${
                schedule.view === "week"
                  ? "bg-brand-700 text-white"
                  : "text-ink hover:bg-white"
              }`}
            >
              Semana
            </Link>
          </div>
        </div>
      </header>

      {feedback && <Toast tone={feedback.tone} message={feedback.message} />}

      {/* Schedule by slot (AC-1) */}
      <section
        aria-labelledby="delivery-schedule-heading"
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2
              id="delivery-schedule-heading"
              className="font-display text-lg font-bold text-ink"
            >
              Visão por janela (
              {schedule.view === "day"
                ? formatYmdBr(schedule.startDate)
                : `${formatYmdBr(schedule.startDate)} a ${formatYmdBr(schedule.endDate)}`}
              )
            </h2>
            <p className="text-xs text-ink-muted">
              Reservas ativas (provisórias + confirmadas) sobre a capacidade das
              regras atuais.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={buildPageHref({
                view: schedule.view,
                date: prevDate,
                unitId: selectedUnitId,
              })}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-200 bg-white px-3 text-sm font-semibold text-ink hover:bg-brand-50"
            >
              ← Anterior
            </Link>
            <Link
              href={buildPageHref({
                view: schedule.view,
                unitId: selectedUnitId,
              })}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-200 bg-white px-3 text-sm font-semibold text-ink hover:bg-brand-50"
            >
              Hoje
            </Link>
            <Link
              href={buildPageHref({
                view: schedule.view,
                date: nextDate,
                unitId: selectedUnitId,
              })}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-200 bg-white px-3 text-sm font-semibold text-ink hover:bg-brand-50"
            >
              Próximo →
            </Link>
          </div>
        </div>

        <div className="space-y-4">
          {schedule.days.map((day) => (
            <div
              key={day.date}
              className="rounded-lg border border-brand-100 bg-brand-50/40 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-ink">
                  {day.weekdayLabel} · {formatYmdBr(day.date)}
                </h3>
                <span className="text-xs font-semibold text-ink-muted">
                  Total: {day.totalBooked} / {day.totalCapacity} reservadas
                </span>
              </div>

              {day.slots.length === 0 ? (
                <p className="mt-2 text-xs text-ink-muted">
                  Nenhuma janela configurada para este dia.
                </p>
              ) : (
                <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {day.slots.map((slot) => (
                    <li
                      key={`${slot.date}-${slot.starts}-${slot.ends}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-brand-200 bg-white px-3 py-2.5 text-sm"
                    >
                      <div>
                        <p className="font-semibold text-ink">
                          {slot.starts}–{slot.ends}
                        </p>
                        <p className="text-xs text-ink-muted">
                          {slot.bookedCount} / {slot.capacity}{" "}
                          {slot.bookedCount === 1 ? "reserva" : "reservas"}
                        </p>
                      </div>
                      <Badge
                        tone={
                          slot.fromLegacyRule
                            ? "warning"
                            : slot.isFull
                              ? "danger"
                              : "brand"
                        }
                      >
                        {slot.fromLegacyRule
                          ? "Regra antiga"
                          : slot.isFull
                            ? "Lotada"
                            : `${slot.remainingCapacity} livre${slot.remainingCapacity === 1 ? "" : "s"}`}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Active delivery orders list */}
      <section
        aria-labelledby="delivery-orders-heading"
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="delivery-orders-heading"
            className="font-display text-lg font-bold text-ink"
          >
            Pedidos de entrega em operação ({orders.items.length})
          </h2>
          {orders.truncated && (
            <span className="text-xs text-ink-muted">
              Exibindo os primeiros {orders.limit} pedidos.
            </span>
          )}
        </div>

        {orders.items.length === 0 ? (
          <p className="rounded-lg border border-brand-100 bg-brand-50/40 p-4 text-sm text-ink-muted">
            Nenhum pedido de entrega em separação, pronto ou em rota nesta
            unidade.
          </p>
        ) : (
          <ul className="space-y-3">
            {orders.items.map((item) => {
              const slotLabel =
                item.deliverySlotStart && item.deliverySlotEnd
                  ? formatDeliverySlotLabel(
                      item.deliverySlotStart,
                      item.deliverySlotEnd,
                    )
                  : "Sem janela";
              const distanceLabel = formatDistancePt(item.deliveryDistanceM);
              return (
                <li
                  key={item.id}
                  className="space-y-3 rounded-xl border border-brand-200 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/admin/pedidos/${item.number}`}
                          className="font-display text-base font-bold text-brand-800 hover:underline"
                        >
                          Pedido {item.number}
                        </Link>
                        <Badge tone="brand">{item.statusLabel}</Badge>
                        {item.deliveryApprox && (
                          <Badge tone="warning">Distância estimada</Badge>
                        )}
                        {item.deliveryAttemptsCount > 0 && (
                          <Badge tone="danger">
                            {item.deliveryAttemptsCount}{" "}
                            {item.deliveryAttemptsCount === 1
                              ? "tentativa falha"
                              : "tentativas falhas"}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-ink">
                        <span className="font-semibold">Janela:</span>{" "}
                        {slotLabel}
                      </p>
                      <p className="text-xs text-ink-muted">
                        {item.neighborhood ? `Bairro: ${item.neighborhood} · ` : ""}
                        {distanceLabel ? `Distância: ${distanceLabel} · ` : ""}
                        Frete:{" "}
                        {item.shippingCents === 0
                          ? "Grátis"
                          : formatBrl(cents(item.shippingCents))}{" "}
                        · {item.itemCount}{" "}
                        {item.itemCount === 1 ? "unidade" : "unidades"}
                      </p>
                      {item.dispatchNote && (
                        <p className="mt-1 text-xs text-ink">
                          <span className="font-semibold">Entregador/obs.:</span>{" "}
                          {item.dispatchNote}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 border-t border-brand-100 pt-3">
                    <Link
                      href={`/admin/pedidos/${item.number}/entrega`}
                      className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-200 bg-white px-3.5 text-sm font-semibold text-ink hover:bg-brand-50"
                    >
                      Ficha de entrega
                    </Link>

                    {item.allowedActions.canStartPreparing && (
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-[44px]"
                        disabled={isPending}
                        onClick={() => handleStartPreparing(item)}
                      >
                        Iniciar separação
                      </Button>
                    )}

                    {item.allowedActions.canMarkOutForDelivery && (
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-[44px]"
                        disabled={isPending}
                        onClick={() => {
                          setFeedback(null);
                          setDispatchNote("");
                          setDispatchTarget(item);
                        }}
                      >
                        Saiu para entrega
                      </Button>
                    )}

                    {item.allowedActions.canRecordDeliveryAttemptFailed && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="min-h-[44px]"
                        disabled={isPending}
                        onClick={() => {
                          setFeedback(null);
                          setAttemptNote("");
                          setAttemptTarget(item);
                        }}
                      >
                        Entrega não concluída
                      </Button>
                    )}

                    {item.allowedActions.canComplete && (
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-[44px]"
                        disabled={isPending}
                        onClick={() => {
                          setFeedback(null);
                          setCompleteTarget(item);
                        }}
                      >
                        Concluir entrega
                      </Button>
                    )}

                    {item.allowedActions.canRescheduleDelivery && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="min-h-[44px]"
                        disabled={isPending}
                        onClick={() => openRescheduleModal(item)}
                      >
                        Reagendar
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Dispatch modal (Saiu para entrega) */}
      <Dialog
        open={dispatchTarget !== null}
        onClose={() => setDispatchTarget(null)}
        title={
          dispatchTarget
            ? `Despachar pedido ${dispatchTarget.number}`
            : "Saiu para entrega"
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-muted">
            Esta ação baixa o estoque reservado, altera o status para{" "}
            <strong>Saiu para entrega</strong> e envia o aviso ao cliente por
            e-mail (sem a observação interna).
          </p>
          <FormField
            id="dispatch-note-input"
            label="Observação interna (opcional, máx. 100 caracteres)"
            hint="Ex.: nome ou telefone do motoboy. Visível apenas para a equipe."
          >
            <Input
              id="dispatch-note-input"
              value={dispatchNote}
              maxLength={DELIVERY_NOTE_MAX_LENGTH}
              onChange={(e) => setDispatchNote(e.target.value)}
              placeholder="Ex.: Motoboy Carlos"
              className="min-h-[44px]"
            />
          </FormField>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px]"
              onClick={() => setDispatchTarget(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleConfirmDispatch}
            >
              Confirmar saída para entrega
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Failed attempt modal */}
      <Dialog
        open={attemptTarget !== null}
        onClose={() => setAttemptTarget(null)}
        title={
          attemptTarget
            ? `Entrega não concluída — ${attemptTarget.number}`
            : "Entrega não concluída"
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-muted">
            O pedido permanece em <strong>Saiu para entrega</strong>. A nota
            fica registrada apenas na linha do tempo interna da equipe.
          </p>
          <FormField
            id="attempt-note-input"
            label="Motivo / observação da tentativa (obrigatório, máx. 100 caracteres)"
          >
            <Textarea
              id="attempt-note-input"
              value={attemptNote}
              maxLength={DELIVERY_NOTE_MAX_LENGTH}
              rows={3}
              onChange={(e) => setAttemptNote(e.target.value)}
              placeholder="Ex.: Cliente ausente no endereço"
            />
          </FormField>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px]"
              onClick={() => setAttemptTarget(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending || attemptNote.trim().length === 0}
              onClick={handleConfirmAttemptFailed}
            >
              Registrar tentativa
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Complete delivery modal */}
      <Dialog
        open={completeTarget !== null}
        onClose={() => setCompleteTarget(null)}
        title={
          completeTarget
            ? `Concluir entrega — ${completeTarget.number}`
            : "Concluir entrega"
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-muted">
            Confirma que o pedido{" "}
            <strong>{completeTarget?.number}</strong> foi entregue ao
            destinatário? Esta ação finaliza o pedido.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px]"
              onClick={() => setCompleteTarget(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending}
              onClick={handleConfirmComplete}
            >
              Confirmar conclusão
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Reschedule modal */}
      <Dialog
        open={rescheduleTarget !== null}
        onClose={() => setRescheduleTarget(null)}
        title={
          rescheduleTarget
            ? `Reagendar entrega — ${rescheduleTarget.number}`
            : "Reagendar entrega"
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-muted">
            Escolha a nova janela disponível. A vaga anterior será liberada e o
            cliente receberá um e-mail com o novo horário.
          </p>
          {loadingSlots ? (
            <p className="text-sm text-ink-muted">Carregando janelas...</p>
          ) : rescheduleSlots.length === 0 ? (
            <p className="text-sm text-accent-900">
              Nenhuma janela disponível nos próximos dias para esta unidade.
            </p>
          ) : (
            <FormField id="reschedule-slot-select" label="Nova janela de entrega">
              <Select
                id="reschedule-slot-select"
                value={selectedSlotKey}
                onChange={(e) => setSelectedSlotKey(e.target.value)}
                className="min-h-[44px]"
              >
                {rescheduleSlots.map((slot) => {
                  const key = `${slot.date}|${slot.starts}|${slot.ends}`;
                  return (
                    <option key={key} value={key}>
                      {formatYmdBr(slot.date)} · {slot.starts}–{slot.ends} (
                      {slot.remainingCapacity}{" "}
                      {slot.remainingCapacity === 1 ? "vaga" : "vagas"})
                    </option>
                  );
                })}
              </Select>
            </FormField>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px]"
              onClick={() => setRescheduleTarget(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              disabled={isPending || loadingSlots || !selectedSlotKey}
              onClick={handleConfirmReschedule}
            >
              Confirmar reagendamento
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
