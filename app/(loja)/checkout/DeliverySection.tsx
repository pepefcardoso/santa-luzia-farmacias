"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, FormField, Input } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isOk } from "@/lib/result";
import type { DeliveryQuoteResultDto } from "@/modules/fulfillment/dto";
import type { CustomerAddressDto } from "@/modules/identity/dto";
import { getDeliverySlotsAction, quoteDeliveryAction } from "./actions";

export interface SerializedDeliverySlot {
  readonly date: string;
  readonly starts: string;
  readonly ends: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly capacity: number;
  readonly bookedCount: number;
  readonly remainingCapacity: number;
}

export interface SelectedDeliveryState {
  readonly savedAddressId?: string;
  readonly address?: {
    readonly cep: string;
    readonly number: string;
    readonly complement?: string;
    readonly reference?: string;
  };
  readonly slot: {
    readonly date: string;
    readonly starts: string;
    readonly ends: string;
  } | null;
  readonly quote: DeliveryQuoteResultDto | null;
  readonly isQuoting: boolean;
}

function formatSlotDatePt(dateYmd: string): string {
  try {
    const [year, month, day] = dateYmd.split("-").map(Number);
    const utcDate = new Date(Date.UTC(year!, month! - 1, day!, 15, 0, 0));
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
    }).format(utcDate);
  } catch {
    return dateYmd;
  }
}

function buildWhatsAppHref(whatsapp: string | null | undefined): string | null {
  if (!whatsapp) return null;
  const digits = whatsapp.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return `https://wa.me/${digits.startsWith("55") ? digits : `55${digits}`}`;
}

export function DeliverySection({
  unitId,
  subtotalCents,
  savedAddresses,
  onChange,
  slotRefreshKey,
}: {
  unitId: string;
  subtotalCents: number;
  savedAddresses: readonly CustomerAddressDto[];
  onChange: (state: SelectedDeliveryState) => void;
  slotRefreshKey: number;
}) {
  const defaultSaved =
    savedAddresses.find((a) => a.isDefault) ?? savedAddresses[0] ?? null;
  const [addressMode, setAddressMode] = useState<"saved" | "manual">(
    defaultSaved ? "saved" : "manual",
  );
  const [selectedSavedId, setSelectedSavedId] = useState<string>(
    defaultSaved?.id ?? "",
  );

  const [cep, setCep] = useState("");
  const [number, setNumber] = useState("");
  const [complement, setComplement] = useState("");
  const [reference, setReference] = useState("");

  const [manualQuoting, setManualQuoting] = useState(false);
  const [loadedSavedQuoteKey, setLoadedSavedQuoteKey] = useState<string | null>(
    null,
  );
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteResult, setQuoteResult] = useState<DeliveryQuoteResultDto | null>(
    null,
  );

  const [slots, setSlots] = useState<SerializedDeliverySlot[]>([]);
  const [loadedSlotsKey, setLoadedSlotsKey] = useState<string | null>(null);
  const [selectedSlotKey, setSelectedSlotKey] = useState<string>("");

  const slotsKey = `${unitId}:${slotRefreshKey}`;
  const loadingSlots = loadedSlotsKey !== slotsKey;

  const savedQuoteKey =
    addressMode === "saved" && selectedSavedId
      ? `${unitId}:${selectedSavedId}:${subtotalCents}`
      : null;
  const quoting =
    manualQuoting ||
    (savedQuoteKey !== null && loadedSavedQuoteKey !== savedQuoteKey);
  const effectiveQuoteResult = quoting ? null : quoteResult;

  // Load 7-day available delivery slots for the unit
  useEffect(() => {
    let cancelled = false;
    void getDeliverySlotsAction({ unitId }).then((res) => {
      if (cancelled) return;
      if (isOk(res)) {
        setSlots(res.value.slots);
        setSelectedSlotKey((prev) => {
          if (
            prev &&
            res.value.slots.some((s) => `${s.date}|${s.starts}|${s.ends}` === prev)
          ) {
            return prev;
          }
          return "";
        });
      } else {
        setSlots([]);
      }
      setLoadedSlotsKey(slotsKey);
    });

    return () => {
      cancelled = true;
    };
  }, [unitId, slotsKey]);

  const runManualQuote = useCallback(
    async (params: { cep: string; street?: string; number: string }) => {
      setManualQuoting(true);
      setQuoteResult(null);
      setQuoteError(null);
      const res = await quoteDeliveryAction({
        unitId,
        cep: params.cep,
        street: params.street,
        number: params.number,
        subtotalCents,
      });
      if (isOk(res)) {
        setQuoteResult(res.value);
      } else {
        setQuoteResult(null);
        setQuoteError(res.error.message);
      }
      setManualQuoting(false);
    },
    [unitId, subtotalCents],
  );

  // Auto-quote when a saved address is selected
  useEffect(() => {
    if (!savedQuoteKey) return;
    const addr = savedAddresses.find((a) => a.id === selectedSavedId);
    if (!addr) return;
    let cancelled = false;
    void quoteDeliveryAction({
      unitId,
      cep: addr.cep,
      street: addr.street || undefined,
      number: addr.number,
      subtotalCents,
    }).then((res) => {
      if (cancelled) return;
      if (isOk(res)) {
        setQuoteResult(res.value);
        setQuoteError(null);
      } else {
        setQuoteResult(null);
        setQuoteError(res.error.message);
      }
      setLoadedSavedQuoteKey(savedQuoteKey);
    });

    return () => {
      cancelled = true;
    };
  }, [savedQuoteKey, selectedSavedId, savedAddresses, unitId, subtotalCents]);

  // Propagate current delivery selection upward
  useEffect(() => {
    const matchedSlot = slots.find(
      (s) => `${s.date}|${s.starts}|${s.ends}` === selectedSlotKey,
    );
    const slotValue = matchedSlot
      ? {
          date: matchedSlot.date,
          starts: matchedSlot.starts,
          ends: matchedSlot.ends,
        }
      : null;

    if (addressMode === "saved" && selectedSavedId) {
      onChange({
        savedAddressId: selectedSavedId,
        slot: slotValue,
        quote: effectiveQuoteResult,
        isQuoting: quoting,
      });
    } else {
      onChange({
        address: {
          cep: cep.trim(),
          number: number.trim(),
          complement: complement.trim() || undefined,
          reference: reference.trim() || undefined,
        },
        slot: slotValue,
        quote: effectiveQuoteResult,
        isQuoting: quoting,
      });
    }
  }, [
    addressMode,
    selectedSavedId,
    cep,
    number,
    complement,
    reference,
    selectedSlotKey,
    slots,
    effectiveQuoteResult,
    quoting,
    onChange,
  ]);

  const slotsByDate = useMemo(() => {
    const map = new Map<string, SerializedDeliverySlot[]>();
    for (const s of slots) {
      const list = map.get(s.date) ?? [];
      list.push(s);
      map.set(s.date, list);
    }
    return Array.from(map.entries());
  }, [slots]);

  function handleCalculateManualQuote() {
    if (!cep.trim() || !number.trim()) {
      setQuoteError("Informe o CEP e o número para calcular o frete.");
      return;
    }
    void runManualQuote({ cep: cep.trim(), number: number.trim() });
  }

  const waHref =
    effectiveQuoteResult && !effectiveQuoteResult.eligible
      ? buildWhatsAppHref(effectiveQuoteResult.whatsapp)
      : null;

  return (
    <div className="space-y-5 rounded-lg border border-brand-200 bg-surface/60 p-4">
      <div className="space-y-3">
        <h3 className="font-display text-sm font-bold text-ink">
          Endereço de entrega (Tubarão-SC)
        </h3>

        {savedAddresses.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-ink-muted">
              Endereços salvos na sua conta
            </legend>
            {savedAddresses.map((addr) => {
              const checked =
                addressMode === "saved" && selectedSavedId === addr.id;
              return (
                <label
                  key={addr.id}
                  className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border-2 p-3 text-sm ${
                    checked
                      ? "border-brand-700 bg-white"
                      : "border-brand-100 bg-white/70"
                  }`}
                >
                  <input
                    type="radio"
                    name="deliveryAddressChoice"
                    value={addr.id}
                    checked={checked}
                    onChange={() => {
                      setQuoteResult(null);
                      setQuoteError(null);
                      setAddressMode("saved");
                      setSelectedSavedId(addr.id);
                    }}
                    className="mt-0.5 h-4 w-4 accent-brand-700"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-semibold text-ink">
                      {addr.label}
                    </span>
                    <span className="block text-xs text-ink-muted">
                      {addr.street}, {addr.number}
                      {addr.complement ? ` — ${addr.complement}` : ""} ·{" "}
                      {addr.neighborhood}, {addr.city} · CEP {addr.cep}
                    </span>
                  </span>
                </label>
              );
            })}

            <label
              className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border-2 p-3 text-sm ${
                addressMode === "manual"
                  ? "border-brand-700 bg-white"
                  : "border-brand-100 bg-white/70"
              }`}
            >
              <input
                type="radio"
                name="deliveryAddressChoice"
                value="manual"
                checked={addressMode === "manual"}
                onChange={() => {
                  setAddressMode("manual");
                  setQuoteResult(null);
                  setQuoteError(null);
                }}
                className="h-4 w-4 accent-brand-700"
              />
              <span className="font-semibold text-ink">
                Usar outro endereço
              </span>
            </label>
          </fieldset>
        )}

        {addressMode === "manual" && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField
                id="delivery-cep"
                label="CEP *"
                hint="Ex.: 88701-000 (somente Tubarão-SC)"
              >
                <Input
                  id="delivery-cep"
                  name="deliveryCep"
                  type="text"
                  inputMode="numeric"
                  autoComplete="postal-code"
                  maxLength={10}
                  value={cep}
                  onChange={(e) => {
                    setCep(e.target.value);
                    setQuoteResult(null);
                  }}
                  placeholder="88701-000"
                />
              </FormField>

              <FormField id="delivery-number" label="Número *">
                <Input
                  id="delivery-number"
                  name="deliveryNumber"
                  type="text"
                  maxLength={30}
                  value={number}
                  onChange={(e) => {
                    setNumber(e.target.value);
                    setQuoteResult(null);
                  }}
                  placeholder="Ex.: 123"
                />
              </FormField>

              <FormField id="delivery-complement" label="Complemento (opcional)">
                <Input
                  id="delivery-complement"
                  name="deliveryComplement"
                  type="text"
                  maxLength={100}
                  value={complement}
                  onChange={(e) => setComplement(e.target.value)}
                  placeholder="Apto, bloco, casa..."
                />
              </FormField>

              <FormField
                id="delivery-reference"
                label="Ponto de referência (opcional)"
              >
                <Input
                  id="delivery-reference"
                  name="deliveryReference"
                  type="text"
                  maxLength={200}
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="Próximo a..."
                />
              </FormField>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={quoting}
              onClick={handleCalculateManualQuote}
            >
              {quoting ? "Calculando frete..." : "Calcular frete"}
            </Button>
          </div>
        )}

        {quoting && (
          <p role="status" className="text-xs text-ink-muted">
            Calculando frete para o endereço informado...
          </p>
        )}

        {quoteError && (
          <div
            role="alert"
            className="rounded-lg border border-accent-700/30 bg-accent-50 p-3 text-xs text-accent-900"
          >
            {quoteError}
          </div>
        )}

        {effectiveQuoteResult && !effectiveQuoteResult.eligible && (
          <div
            role="alert"
            className="space-y-2 rounded-lg border border-accent-700/30 bg-accent-50 p-3 text-xs text-accent-900"
          >
            <p className="font-semibold">{effectiveQuoteResult.message}</p>
            {waHref && (
              <p>
                <a
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-brand-800 underline"
                >
                  Falar com a unidade pelo WhatsApp
                </a>
              </p>
            )}
          </div>
        )}

        {effectiveQuoteResult && effectiveQuoteResult.eligible && (
          <div
            role="status"
            className="rounded-lg border border-brand-200 bg-white p-3 text-xs space-y-1"
          >
            <p className="font-semibold text-brand-800">
              Entrega disponível · Frete:{" "}
              {effectiveQuoteResult.freeDelivery ||
              effectiveQuoteResult.feeCents === 0
                ? "Grátis"
                : formatBrl(cents(effectiveQuoteResult.feeCents))}
            </p>
            <p className="text-ink-muted">
              {effectiveQuoteResult.resolvedAddress.street}
              {effectiveQuoteResult.resolvedAddress.neighborhood
                ? ` — ${effectiveQuoteResult.resolvedAddress.neighborhood}`
                : ""}
              , {effectiveQuoteResult.resolvedAddress.city}/
              {effectiveQuoteResult.resolvedAddress.state}
            </p>
          </div>
        )}
      </div>

      {/* Delivery Slot Selector (7-day horizon) */}
      <div className="space-y-3 border-t border-brand-200 pt-4">
        <h3 className="font-display text-sm font-bold text-ink">
          Janela de entrega *
        </h3>

        {loadingSlots ? (
          <p className="text-xs text-ink-muted">
            Carregando janelas disponíveis...
          </p>
        ) : slotsByDate.length === 0 ? (
          <p role="status" className="text-xs text-accent-900">
            Não há janelas de entrega disponíveis nos próximos 7 dias para esta
            unidade.
          </p>
        ) : (
          <fieldset className="space-y-3">
            <legend className="text-xs text-ink-muted">
              Escolha o dia e horário desejados (próximos 7 dias):
            </legend>
            {slotsByDate.map(([dateYmd, daySlots]) => (
              <div key={dateYmd} className="space-y-1.5">
                <p className="text-xs font-semibold capitalize text-ink">
                  {formatSlotDatePt(dateYmd)}
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {daySlots.map((slot) => {
                    const key = `${slot.date}|${slot.starts}|${slot.ends}`;
                    const checked = selectedSlotKey === key;
                    return (
                      <label
                        key={key}
                        className={`flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border-2 px-3 py-2 text-xs font-semibold transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-700 ${
                          checked
                            ? "border-brand-700 bg-brand-50 text-brand-800"
                            : "border-brand-200 bg-white text-ink hover:border-brand-400"
                        }`}
                      >
                        <input
                          type="radio"
                          name="deliverySlot"
                          value={key}
                          checked={checked}
                          onChange={() => setSelectedSlotKey(key)}
                          className="sr-only"
                        />
                        <span>
                          {slot.starts}–{slot.ends}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </fieldset>
        )}
      </div>
    </div>
  );
}
