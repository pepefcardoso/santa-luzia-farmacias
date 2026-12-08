"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { Badge, Button, Input, Toast, type BadgeTone } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isOk } from "@/lib/result";
import {
  ADMIN_ORDER_TABS,
  ADMIN_TAB_LABELS_PT,
  FISCAL_PENDING_ELIGIBLE_STATUSES,
  FISCAL_STATUS_LABELS_PT,
  FULFILLMENT_TYPE_LABELS_PT,
  ORDER_SOUND_STORAGE_KEY,
  parseOrderSoundPreference,
  PAYMENT_MODE_LABELS_PT,
  serializeOrderSoundPreference,
  type AdminOrderTab,
  type FiscalStatus,
  type OrderSlaLevel,
  type OrderStatus,
  type StaffOrderListPageDto,
} from "@/modules/orders/dto";
import { searchStaffOrdersAction } from "./actions";

const POLL_INTERVAL_MS = 15_000;

const soundListeners = new Set<() => void>();

function subscribeSoundPref(callback: () => void): () => void {
  soundListeners.add(callback);
  const onStorage = (e: StorageEvent) => {
    if (e.key === ORDER_SOUND_STORAGE_KEY) {
      callback();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    soundListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function getSoundPrefSnapshot(): boolean {
  try {
    return parseOrderSoundPreference(
      window.localStorage.getItem(ORDER_SOUND_STORAGE_KEY),
    );
  } catch {
    return false;
  }
}

function getSoundPrefServerSnapshot(): boolean {
  return false;
}

function slaTone(level: OrderSlaLevel): BadgeTone {
  if (level === "breached") return "danger";
  if (level === "warning") return "warning";
  if (level === "ok") return "brand";
  return "neutral";
}

function fiscalTone(
  fiscalStatus: FiscalStatus,
  orderStatus: OrderStatus,
): BadgeTone {
  if (fiscalStatus === "invoiced" || fiscalStatus === "entered") return "brand";
  if (FISCAL_PENDING_ELIGIBLE_STATUSES.includes(orderStatus)) return "warning";
  return "neutral";
}

function playNotificationTone() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // Audio playback may be blocked by browser autoplay policy
  }
}

function buildQueueUrl(params: {
  tab: AdminOrderTab;
  dateFrom?: string;
  dateTo?: string;
  fiscalPendingOnly?: boolean;
  cursor?: string | null;
}): string {
  const qs = new URLSearchParams();
  qs.set("aba", params.tab);
  if (params.dateFrom) qs.set("de", params.dateFrom);
  if (params.dateTo) qs.set("ate", params.dateTo);
  if (params.fiscalPendingOnly) qs.set("fiscal", "pendente");
  if (params.cursor) qs.set("cursor", params.cursor);
  return `/admin/pedidos?${qs.toString()}`;
}

export interface OrdersQueueClientProps {
  initialData: StaffOrderListPageDto;
  activeTab: AdminOrderTab;
  activeUnitId: string | null;
  activeUnitName: string;
  showUnitBadge: boolean;
  initialDateFrom: string;
  initialDateTo: string;
  fiscalPendingOnly: boolean;
}

export function OrdersQueueClient({
  initialData,
  activeTab,
  activeUnitId,
  activeUnitName,
  showUnitBadge,
  initialDateFrom,
  initialDateTo,
  fiscalPendingOnly,
}: OrdersQueueClientProps) {
  const router = useRouter();
  const [searchResult, setSearchResult] =
    useState<StaffOrderListPageDto | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [activeSearchQuery, setActiveSearchQuery] = useState("");
  const [dateFrom, setDateFrom] = useState(initialDateFrom);
  const [dateTo, setDateTo] = useState(initialDateTo);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isSearching, startSearchTransition] = useTransition();
  const soundEnabled = useSyncExternalStore(
    subscribeSoundPref,
    getSoundPrefSnapshot,
    getSoundPrefServerSnapshot,
  );

  const data =
    activeSearchQuery && searchResult ? searchResult : initialData;

  const prevPendingCountRef = useRef<number>(initialData.counts.pending);

  // Update document.title with pending counter ONLY (zero PII, Invariante 12)
  useEffect(() => {
    const pendingCount = data.counts.pending;
    document.title =
      pendingCount > 0
        ? `(${pendingCount}) Pedidos — Santa Luzia Admin`
        : "Pedidos — Santa Luzia Admin";

    if (soundEnabled && pendingCount > prevPendingCountRef.current) {
      playNotificationTone();
    }
    prevPendingCountRef.current = pendingCount;
  }, [data.counts.pending, soundEnabled]);

  const runSearch = useCallback(
    (queryValue: string, nextCursor?: string) => {
      const trimmed = queryValue.trim();
      setSearchError(null);

      if (!trimmed && !nextCursor) {
        setActiveSearchQuery("");
        setSearchResult(null);
        return;
      }

      startSearchTransition(async () => {
        const res = await searchStaffOrdersAction({
          unitId: activeUnitId ?? undefined,
          tab: activeTab,
          query: trimmed || undefined,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          fiscalPendingOnly,
          cursor: nextCursor,
        });
        if (isOk(res)) {
          setActiveSearchQuery(trimmed);
          setSearchResult(res.value);
        } else {
          setSearchError(res.error.message);
        }
      });
    },
    [activeUnitId, activeTab, dateFrom, dateTo, fiscalPendingOnly],
  );

  // 15s polling with router.refresh(), paused when tab is hidden
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      if (activeSearchQuery) {
        runSearch(activeSearchQuery);
      } else {
        router.refresh();
      }
    };

    const intervalId = window.setInterval(tick, POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (!document.hidden) {
        tick();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, activeSearchQuery, runSearch]);

  const toggleSound = () => {
    const next = !soundEnabled;
    try {
      window.localStorage.setItem(
        ORDER_SOUND_STORAGE_KEY,
        serializeOrderSoundPreference(next),
      );
      for (const listener of soundListeners) {
        listener();
      }
    } catch {
      // Ignore storage quota errors
    }
    if (next) {
      playNotificationTone();
    }
  };

  const handleDateFilterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setActiveSearchQuery("");
    setSearchInput("");
    router.push(
      buildQueueUrl({
        tab: activeTab,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        fiscalPendingOnly,
      }),
    );
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runSearch(searchInput);
  };

  const handleClearSearch = () => {
    setSearchInput("");
    setActiveSearchQuery("");
    setSearchError(null);
    setSearchResult(null);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">Pedidos</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Fila de atendimento ·{" "}
            <strong className="text-ink">{activeUnitName}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={soundEnabled ? "primary" : "secondary"}
            size="sm"
            className="min-h-[44px]"
            aria-pressed={soundEnabled}
            onClick={toggleSound}
          >
            {soundEnabled ? "Aviso sonoro: ligado" : "Aviso sonoro: desligado"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="min-h-[44px]"
            onClick={() =>
              activeSearchQuery ? runSearch(activeSearchQuery) : router.refresh()
            }
          >
            Atualizar
          </Button>
        </div>
      </div>

      {/* Status group tabs */}
      <nav
        aria-label="Grupos de status dos pedidos"
        className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
      >
        {ADMIN_ORDER_TABS.map((tab) => {
          const isActive = !fiscalPendingOnly && tab === activeTab;
          const count = data.counts[tab];
          return (
            <Link
              key={tab}
              href={buildQueueUrl({
                tab,
                dateFrom: dateFrom || undefined,
                dateTo: dateTo || undefined,
                fiscalPendingOnly: false,
              })}
              onClick={() => {
                setActiveSearchQuery("");
                setSearchInput("");
              }}
              aria-current={isActive ? "page" : undefined}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 ${
                isActive
                  ? "border-brand-700 bg-brand-700 text-white"
                  : "border-brand-200 bg-white text-ink hover:bg-brand-50"
              }`}
            >
              <span>{ADMIN_TAB_LABELS_PT[tab]}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                  isActive
                    ? "bg-white/20 text-white"
                    : tab === "pending" && count > 0
                      ? "bg-accent-100 text-accent-900"
                      : "bg-brand-100 text-brand-900"
                }`}
              >
                {count}
              </span>
            </Link>
          );
        })}

        <Link
          href={buildQueueUrl({
            tab: activeTab,
            dateFrom: dateFrom || undefined,
            dateTo: dateTo || undefined,
            fiscalPendingOnly: !fiscalPendingOnly,
          })}
          onClick={() => {
            setActiveSearchQuery("");
            setSearchInput("");
          }}
          aria-current={fiscalPendingOnly ? "page" : undefined}
          className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 ${
            fiscalPendingOnly
              ? "border-accent-700 bg-accent-700 text-white"
              : "border-brand-200 bg-white text-ink hover:bg-brand-50"
          }`}
        >
          <span>Pendente de lançamento</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-bold ${
              fiscalPendingOnly
                ? "bg-white/20 text-white"
                : data.fiscalPendingCount > 0
                  ? "bg-accent-100 text-accent-900"
                  : "bg-brand-100 text-brand-900"
            }`}
          >
            {data.fiscalPendingCount}
          </span>
        </Link>
      </nav>

      {/* Filters: PII-safe POST search + non-PII date range */}
      <section
        aria-label="Filtros da fila de pedidos"
        className="grid gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm md:grid-cols-2"
      >
        <form onSubmit={handleSearchSubmit} className="flex flex-wrap gap-2">
          <div className="min-w-[200px] flex-1">
            <label
              htmlFor="orders-search"
              className="mb-1 block text-xs font-semibold text-ink-muted"
            >
              Buscar por número, nome ou telefone
            </label>
            <Input
              id="orders-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Ex.: SL-000012, Maria ou (48) 99999"
              className="min-h-[44px]"
            />
          </div>
          <div className="flex items-end gap-2">
            <Button
              type="submit"
              size="sm"
              className="min-h-[44px]"
              disabled={isSearching}
            >
              {isSearching ? "Buscando..." : "Buscar"}
            </Button>
            {activeSearchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-[44px]"
                onClick={handleClearSearch}
              >
                Limpar
              </Button>
            )}
          </div>
        </form>

        <form onSubmit={handleDateFilterSubmit} className="flex flex-wrap gap-2">
          <div className="min-w-[130px] flex-1">
            <label
              htmlFor="orders-date-from"
              className="mb-1 block text-xs font-semibold text-ink-muted"
            >
              De
            </label>
            <Input
              id="orders-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="min-h-[44px]"
            />
          </div>
          <div className="min-w-[130px] flex-1">
            <label
              htmlFor="orders-date-to"
              className="mb-1 block text-xs font-semibold text-ink-muted"
            >
              Até
            </label>
            <Input
              id="orders-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="min-h-[44px]"
            />
          </div>
          <div className="flex items-end gap-2">
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              className="min-h-[44px]"
            >
              Filtrar datas
            </Button>
            {(dateFrom || dateTo) && (
              <Link
                href={buildQueueUrl({ tab: activeTab })}
                onClick={() => {
                  setDateFrom("");
                  setDateTo("");
                }}
                className="inline-flex min-h-[44px] items-center rounded-lg px-3 text-sm font-semibold text-ink-muted hover:text-ink"
              >
                Limpar
              </Link>
            )}
          </div>
        </form>
      </section>

      {searchError && <Toast tone="danger" message={searchError} />}

      {activeSearchQuery && (
        <p className="text-xs text-ink-muted" role="status">
          Exibindo resultados da busca na aba{" "}
          <strong>{ADMIN_TAB_LABELS_PT[activeTab]}</strong>.
        </p>
      )}

      {/* Orders list */}
      {data.items.length === 0 ? (
        <div className="rounded-xl border border-brand-200 bg-white p-8 text-center shadow-sm">
          <p className="font-display text-base font-bold text-ink">
            Nenhum pedido em {ADMIN_TAB_LABELS_PT[activeTab]}
          </p>
          <p className="mt-1 text-sm text-ink-muted">
            Novos pedidos aparecerão automaticamente a cada 15 segundos.
          </p>
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Lista de pedidos">
          {data.items.map((item) => (
            <li key={item.id}>
              <Link
                href={`/admin/pedidos/${item.number}`}
                className="block rounded-xl border border-brand-200 bg-white p-4 shadow-sm transition-colors hover:border-brand-400 hover:bg-brand-50/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-base font-bold text-ink">
                      {item.number}
                    </span>
                    <Badge tone={slaTone(item.sla.level)}>
                      {item.sla.label}
                    </Badge>
                    {showUnitBadge && (
                      <Badge tone="neutral">{item.unitShortName}</Badge>
                    )}
                  </div>
                  <span className="font-display text-base font-bold text-brand-800">
                    {formatBrl(cents(item.totalCents))}
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink">
                  <span>
                    Cliente: <strong>{item.customerFirstName}</strong>
                  </span>
                  <span className="text-ink-muted">
                    {item.itemCount}{" "}
                    {item.itemCount === 1 ? "item" : "itens"}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Badge tone="neutral">{item.statusLabel}</Badge>
                  <Badge tone="neutral">
                    {FULFILLMENT_TYPE_LABELS_PT[item.fulfillmentType]}
                  </Badge>
                  <Badge tone="neutral">
                    {PAYMENT_MODE_LABELS_PT[item.paymentMode]}
                  </Badge>
                  <Badge tone={fiscalTone(item.fiscalStatus, item.status)}>
                    {FISCAL_STATUS_LABELS_PT[item.fiscalStatus]}
                  </Badge>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {data.nextCursor && (
        <div className="flex justify-center pt-2">
          {activeSearchQuery ? (
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              disabled={isSearching}
              onClick={() => runSearch(activeSearchQuery, data.nextCursor!)}
            >
              Carregar próximos pedidos
            </Button>
          ) : (
            <Link
              href={buildQueueUrl({
                tab: activeTab,
                dateFrom: dateFrom || undefined,
                dateTo: dateTo || undefined,
                fiscalPendingOnly,
                cursor: data.nextCursor,
              })}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-brand-200 bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-brand-50"
            >
              Próxima página →
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
