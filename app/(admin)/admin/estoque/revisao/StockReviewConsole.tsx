"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Badge, Button, ProductImage, Toast } from "@/app/_ui";
import type { CategoryDto } from "@/modules/catalog/dto";
import {
  isBigStockDrop,
  MAX_REVIEW_BATCH_SIZE,
  type SaveStockReviewLineResult,
  type StockReviewPageDto,
  type StockReviewPresetFilter,
  type StockWarning,
} from "@/modules/inventory/dto";
import {
  exportStockReviewCsvAction,
  saveStockReviewAction,
} from "./actions";

const STORAGE_TTL_MS = 12 * 60 * 60 * 1_000; // 12 hours

interface PendingEdit {
  rawValue: string;
  loadedOnHand: number;
  loadedVersion: number;
  confirmedBig?: boolean;
}

interface StoredDraft {
  savedAt: number;
  edits: Record<string, PendingEdit>;
  reviewed: string[];
}

interface LineFeedback {
  status: "ok" | "conflict" | "error";
  message: string;
  currentOnHand?: number;
  currentVersion?: number;
  warnings?: StockWarning[];
  needsBigConfirm?: boolean;
}

function storageKey(actorId: string, unitId: string): string {
  return `sl_stock_review_v1:${actorId}:${unitId}`;
}

function loadDraftFromSession(
  actorId: string,
  unitId: string,
): { edits: Record<string, PendingEdit>; reviewed: string[] } {
  if (typeof window === "undefined") return { edits: {}, reviewed: [] };
  try {
    const raw = window.sessionStorage.getItem(storageKey(actorId, unitId));
    if (!raw) return { edits: {}, reviewed: [] };
    const parsed = JSON.parse(raw) as StoredDraft;
    if (
      !parsed ||
      typeof parsed.savedAt !== "number" ||
      Date.now() - parsed.savedAt > STORAGE_TTL_MS
    ) {
      window.sessionStorage.removeItem(storageKey(actorId, unitId));
      return { edits: {}, reviewed: [] };
    }
    return {
      edits: parsed.edits ?? {},
      reviewed: Array.isArray(parsed.reviewed) ? parsed.reviewed : [],
    };
  } catch {
    return { edits: {}, reviewed: [] };
  }
}

function saveDraftToSession(
  actorId: string,
  unitId: string,
  edits: Record<string, PendingEdit>,
  reviewed: string[],
): void {
  if (typeof window === "undefined") return;
  try {
    if (Object.keys(edits).length === 0 && reviewed.length === 0) {
      window.sessionStorage.removeItem(storageKey(actorId, unitId));
      return;
    }
    const payload: StoredDraft = {
      savedAt: Date.now(),
      edits,
      reviewed,
    };
    window.sessionStorage.setItem(
      storageKey(actorId, unitId),
      JSON.stringify(payload),
    );
  } catch {
    // Ignore sessionStorage quota errors
  }
}

export function StockReviewConsole({
  actorId,
  units,
  selectedUnit,
  categories,
  pageData,
  initialFilters,
}: {
  actorId: string;
  units: Array<{ id: string; slug: string; name: string; shortName: string }>;
  selectedUnit: { id: string; slug: string; name: string; shortName: string };
  categories: CategoryDto[];
  pageData: StockReviewPageDto;
  initialFilters: {
    query: string;
    categoryId: string;
    preset: StockReviewPresetFilter;
    hasCursor: boolean;
  };
}) {
  const router = useRouter();
  const [edits, setEdits] = useState<Record<string, PendingEdit>>(() =>
    loadDraftFromSession(actorId, selectedUnit.id).edits,
  );
  const [reviewedSet, setReviewedSet] = useState<Set<string>>(
    () => new Set(loadDraftFromSession(actorId, selectedUnit.id).reviewed),
  );
  const [onlySessionChanged, setOnlySessionChanged] = useState(false);
  const [lineFeedback, setLineFeedback] = useState<
    Record<string, LineFeedback>
  >({});
  const [banner, setBanner] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  // Persist pending changes in sessionStorage (12h TTL)
  useEffect(() => {
    saveDraftToSession(actorId, selectedUnit.id, edits, Array.from(reviewedSet));
  }, [actorId, selectedUnit.id, edits, reviewedSet]);

  const pendingCount = Object.keys(edits).length + reviewedSet.size;

  // Warn before closing/reloading tab with unsaved changes
  useEffect(() => {
    if (pendingCount === 0) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [pendingCount]);

  const visibleItems = onlySessionChanged
    ? pageData.items.filter(
        (item) =>
          edits[item.productId] !== undefined ||
          reviewedSet.has(item.productId),
      )
    : pageData.items;

  function buildUrl(overrides: Record<string, string | undefined>): string {
    const sp = new URLSearchParams();
    const unitId = overrides.unitId ?? selectedUnit.id;
    const q = overrides.q !== undefined ? overrides.q : initialFilters.query;
    const categoryId =
      overrides.categoryId !== undefined
        ? overrides.categoryId
        : initialFilters.categoryId;
    const preset =
      overrides.preset !== undefined ? overrides.preset : initialFilters.preset;

    sp.set("unitId", unitId);
    if (q) sp.set("q", q);
    if (categoryId) sp.set("categoryId", categoryId);
    if (preset && preset !== "all") sp.set("preset", preset);
    if (overrides.cursorName && overrides.cursorId) {
      sp.set("cursorName", overrides.cursorName);
      sp.set("cursorId", overrides.cursorId);
    }
    return `/admin/estoque/revisao?${sp.toString()}`;
  }

  function handleUnitSwitch(nextUnitId: string) {
    if (nextUnitId === selectedUnit.id) return;
    if (pendingCount > 0) {
      const ok = window.confirm(
        `Você tem ${pendingCount} alteração(ões) pendente(s) em ${selectedUnit.shortName}. Deseja trocar de unidade mesmo assim?`,
      );
      if (!ok) return;
    }
    router.push(
      buildUrl({
        unitId: nextUnitId,
        cursorName: undefined,
        cursorId: undefined,
      }),
    );
  }

  function handleStockInputChange(
    productId: string,
    rawValue: string,
    loadedOnHand: number,
    loadedVersion: number,
  ) {
    // Allow digits only (still keep empty string while user types)
    const trimmed = rawValue.trim();
    if (trimmed === String(loadedOnHand)) {
      setEdits((prev) => {
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      return;
    }
    setEdits((prev) => ({
      ...prev,
      [productId]: {
        rawValue,
        loadedOnHand,
        loadedVersion,
        confirmedBig: prev[productId]?.confirmedBig,
      },
    }));
  }

  function handleKeyDown(
    event: KeyboardEvent<HTMLInputElement>,
    rowIndex: number,
  ) {
    if (event.key === "Enter") {
      event.preventDefault();
      const nextInput = inputRefs.current[rowIndex + 1];
      if (nextInput) {
        nextInput.focus();
        nextInput.select();
      }
    }
  }

  function toggleReviewed(productId: string) {
    setReviewedSet((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) {
        next.delete(productId);
      } else {
        next.add(productId);
      }
      return next;
    });
  }

  function markVisiblePageReviewed() {
    setReviewedSet((prev) => {
      const next = new Set(prev);
      for (const item of visibleItems) {
        if (!edits[item.productId]) {
          next.add(item.productId);
        }
      }
      return next;
    });
  }

  function discardAll() {
    setEdits({});
    setReviewedSet(new Set());
    setLineFeedback({});
    setBanner(null);
  }

  function applyConflictAnyway(
    productId: string,
    currentOnHand: number,
    currentVersion: number,
  ) {
    setEdits((prev) => {
      const existing = prev[productId];
      if (!existing) return prev;
      return {
        ...prev,
        [productId]: {
          ...existing,
          loadedOnHand: currentOnHand,
          loadedVersion: currentVersion,
        },
      };
    });
    setLineFeedback((prev) => {
      const next = { ...prev };
      delete next[productId];
      return next;
    });
  }

  function confirmBigDrop(productId: string) {
    setEdits((prev) => {
      const existing = prev[productId];
      if (!existing) return prev;
      return {
        ...prev,
        [productId]: { ...existing, confirmedBig: true },
      };
    });
    setLineFeedback((prev) => {
      const next = { ...prev };
      delete next[productId];
      return next;
    });
  }

  async function handleSaveAll() {
    const editEntries = Object.entries(edits);
    const reviewedList = Array.from(reviewedSet).filter(
      (id) => edits[id] === undefined,
    );

    if (editEntries.length === 0 && reviewedList.length === 0) {
      return;
    }

    // Check client-side big-drop confirmation before submitting
    const unconfirmedDrops = editEntries.filter(([, e]) => {
      if (e.confirmedBig) return false;
      const parsed = Number(e.rawValue);
      if (!Number.isInteger(parsed) || parsed < 0) return false;
      return isBigStockDrop({
        before: e.loadedOnHand,
        after: parsed,
        bigChangeConfirmPct: pageData.bigChangeConfirmPct,
      });
    });

    const autoConfirmed = new Set<string>();
    if (unconfirmedDrops.length > 0) {
      const ok = window.confirm(
        `${unconfirmedDrops.length} item(ns) têm redução acentuada de estoque (≥ ${pageData.bigChangeConfirmPct}% ou zerando item com saldo relevante). Confirma aplicar essas reduções?`,
      );
      if (!ok) {
        return;
      }
      for (const [id] of unconfirmedDrops) {
        autoConfirmed.add(id);
      }
    }

    setSaving(true);
    setBanner(null);

    const remainingEdits: Record<string, PendingEdit> = { ...edits };
    const remainingReviewed = new Set(reviewedSet);
    const nextFeedback: Record<string, LineFeedback> = { ...lineFeedback };
    let totalOk = 0;
    let totalConflicts = 0;
    let totalErrors = 0;
    let totalCounted = 0;

    try {
      // Send changes in sequential batches of <= 200
      for (let i = 0; i < editEntries.length; i += MAX_REVIEW_BATCH_SIZE) {
        const chunk = editEntries.slice(i, i + MAX_REVIEW_BATCH_SIZE);
        const changes = chunk.map(([productId, e]) => ({
          productId,
          newOnHand:
            e.rawValue.trim() === "" ? "" : Number(e.rawValue.trim()),
          loadedVersion: e.loadedVersion,
        }));
        const confirmedBig = chunk
          .filter(([id, e]) => e.confirmedBig || autoConfirmed.has(id))
          .map(([id]) => id);

        const res = await saveStockReviewAction({
          unitId: selectedUnit.id,
          changes,
          reviewed: [],
          confirmedBig,
        });

        if (!res.ok) {
          setBanner({ tone: "danger", message: res.error.message });
          return;
        }

        for (const r of res.value.results as SaveStockReviewLineResult[]) {
          if (r.status === "ok") {
            totalOk += 1;
            delete remainingEdits[r.productId];
            remainingReviewed.delete(r.productId);
            if (r.warnings.length > 0) {
              nextFeedback[r.productId] = {
                status: "ok",
                message: `Salvo (${r.after}). Atenção: há ${r.warnings[0]!.reservedQty} unidade(s) reservada(s) acima do físico.`,
                warnings: r.warnings,
              };
            } else {
              delete nextFeedback[r.productId];
            }
          } else if (r.status === "conflict") {
            totalConflicts += 1;
            nextFeedback[r.productId] = {
              status: "conflict",
              message: r.message,
              currentOnHand: r.currentOnHand,
              currentVersion: r.currentVersion,
            };
          } else {
            totalErrors += 1;
            nextFeedback[r.productId] = {
              status: "error",
              message: r.message,
              needsBigConfirm: r.code === "BIG_CHANGE_CONFIRMATION_REQUIRED",
            };
          }
        }
      }

      // Send unchanged "Conferido" items in sequential batches of <= 200
      for (let i = 0; i < reviewedList.length; i += MAX_REVIEW_BATCH_SIZE) {
        const chunk = reviewedList.slice(i, i + MAX_REVIEW_BATCH_SIZE);
        const res = await saveStockReviewAction({
          unitId: selectedUnit.id,
          changes: [],
          reviewed: chunk,
          confirmedBig: [],
        });

        if (!res.ok) {
          setBanner({ tone: "danger", message: res.error.message });
          return;
        }

        for (const id of res.value.countedProductIds) {
          remainingReviewed.delete(id);
          totalCounted += 1;
        }
      }

      setEdits(remainingEdits);
      setReviewedSet(remainingReviewed);
      setLineFeedback(nextFeedback);

      if (totalConflicts > 0 || totalErrors > 0) {
        setBanner({
          tone: "danger",
          message: `Salvos: ${totalOk} alteração(ões) e ${totalCounted} conferido(s). Pendentes: ${totalConflicts} conflito(s) e ${totalErrors} erro(s).`,
        });
      } else {
        setBanner({
          tone: "brand",
          message: `Revisão salva com sucesso (${totalOk} alteração(ões), ${totalCounted} conferido(s)).`,
        });
      }

      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const res = await exportStockReviewCsvAction({
        unitId: selectedUnit.id,
        query: initialFilters.query || undefined,
        categoryId: initialFilters.categoryId || undefined,
        preset: initialFilters.preset,
      });

      if (!res.ok) {
        setBanner({ tone: "danger", message: res.error.message });
        return;
      }

      const blob = new Blob([res.value.csv], {
        type: "text/csv;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = res.value.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-6 pb-20">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Revisão de estoque
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Edite as quantidades físicas de{" "}
            <strong className="text-ink">{selectedUnit.name}</strong> e salve em
            lote. Enter avança para a próxima linha.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {units.length > 1 && (
            <select
              aria-label="Selecionar unidade"
              value={selectedUnit.id}
              onChange={(e) => handleUnitSwitch(e.target.value)}
              className="rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm font-semibold text-ink"
            >
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={markVisiblePageReviewed}
          >
            Marcar página como conferida
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={exporting}
            onClick={handleExportCsv}
          >
            {exporting ? "Exportando..." : "Exportar CSV"}
          </Button>
        </div>
      </div>

      {banner && <Toast tone={banner.tone} message={banner.message} />}

      <form
        method="GET"
        action="/admin/estoque/revisao"
        className="grid gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-5"
      >
        <input type="hidden" name="unitId" value={selectedUnit.id} />

        <input
          type="search"
          name="q"
          defaultValue={initialFilters.query}
          placeholder="Buscar nome, EAN ou SKU..."
          className="rounded-lg border border-brand-200 px-3 py-2 text-sm text-ink lg:col-span-2"
        />

        <select
          name="categoryId"
          defaultValue={initialFilters.categoryId}
          className="rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
        >
          <option value="">Todas as categorias</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          name="preset"
          defaultValue={initialFilters.preset}
          className="rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
        >
          <option value="all">Todos os produtos</option>
          <option value="out_of_stock">Sem estoque</option>
          <option value="low_stock">
            Estoque baixo (≤ {pageData.lowThreshold})
          </option>
          <option value="stale">
            Não revisado (&gt; {pageData.reviewStaleDays} dias)
          </option>
        </select>

        <div className="flex items-center gap-2">
          <Button type="submit" size="sm">
            Filtrar
          </Button>
          <label className="inline-flex items-center gap-1.5 text-xs text-ink">
            <input
              type="checkbox"
              checked={onlySessionChanged}
              onChange={(e) => setOnlySessionChanged(e.target.checked)}
            />
            Alterados ({pendingCount})
          </label>
        </div>
      </form>

      {/* Desktop table */}
      <div className="hidden overflow-x-auto rounded-xl border border-brand-200 bg-white shadow-sm md:block">
        <table className="min-w-full divide-y divide-brand-100 text-left text-sm">
          <thead className="bg-surface-muted/50 text-xs uppercase text-ink-muted">
            <tr>
              <th className="px-3 py-3">Produto</th>
              <th className="px-3 py-3">Categoria</th>
              <th className="px-3 py-3">Estoque físico</th>
              <th className="px-3 py-3">Res. / Disp.</th>
              <th className="px-3 py-3">Última revisão</th>
              <th className="px-3 py-3 text-center">Conferido</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-brand-100">
            {visibleItems.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="px-4 py-8 text-center text-ink-muted"
                >
                  Nenhum produto encontrado com os filtros atuais.
                </td>
              </tr>
            ) : (
              visibleItems.map((item, idx) => {
                const pending = edits[item.productId];
                const inputVal = pending
                  ? pending.rawValue
                  : String(item.onHand);
                const fb = lineFeedback[item.productId];
                const isReviewed = reviewedSet.has(item.productId);

                return (
                  <tr
                    key={item.productId}
                    className={
                      fb?.status === "conflict" || fb?.status === "error"
                        ? "bg-red-50/40"
                        : pending
                          ? "bg-brand-50/40"
                          : ""
                    }
                  >
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 shrink-0 overflow-hidden rounded border border-brand-100 bg-surface-muted">
                          {item.primaryImageStorageKey ? (
                            <ProductImage
                              storageKey={item.primaryImageStorageKey}
                              alt={item.primaryImageAlt ?? item.name}
                              width={item.primaryImageWidth ?? 64}
                              height={item.primaryImageHeight ?? 64}
                              sizes="40px"
                              className="h-full w-full object-cover"
                            />
                          ) : null}
                        </div>
                        <div>
                          <div className="font-semibold text-ink">
                            {item.name}
                          </div>
                          <div className="text-xs text-ink-muted">
                            {item.ean ? `EAN ${item.ean}` : "Sem EAN"}
                            {item.sku ? ` · SKU ${item.sku}` : ""}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-ink-muted">
                      {item.categoryName}
                    </td>
                    <td className="px-3 py-3">
                      <input
                        ref={(el) => {
                          inputRefs.current[idx] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        aria-label={`Estoque físico de ${item.name}`}
                        value={inputVal}
                        onChange={(e) =>
                          handleStockInputChange(
                            item.productId,
                            e.target.value,
                            item.onHand,
                            item.version,
                          )
                        }
                        onKeyDown={(e) => handleKeyDown(e, idx)}
                        className="w-24 rounded-lg border border-brand-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-ink focus:border-brand-700 focus:outline-none"
                      />
                      {fb && (
                        <div className="mt-1 space-y-1 text-xs">
                          <p
                            className={
                              fb.status === "ok"
                                ? "text-amber-800"
                                : "text-red-700"
                            }
                          >
                            {fb.message}
                          </p>
                          {fb.status === "conflict" &&
                            fb.currentOnHand !== undefined &&
                            fb.currentVersion !== undefined && (
                              <button
                                type="button"
                                onClick={() =>
                                  applyConflictAnyway(
                                    item.productId,
                                    fb.currentOnHand!,
                                    fb.currentVersion!,
                                  )
                                }
                                className="font-semibold text-brand-700 underline"
                              >
                                Aplicar mesmo assim (versão {fb.currentVersion})
                              </button>
                            )}
                          {fb.needsBigConfirm && (
                            <button
                              type="button"
                              onClick={() => confirmBigDrop(item.productId)}
                              className="font-semibold text-brand-700 underline"
                            >
                              Confirmar redução acentuada
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-xs">
                      <div>
                        Res.: <strong>{item.reserved}</strong>
                      </div>
                      <div>
                        Disp.: <strong>{item.available}</strong>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs text-ink-muted">
                      {item.countedAt ? (
                        <div>
                          <div>
                            {new Date(item.countedAt).toLocaleDateString(
                              "pt-BR",
                              { timeZone: "America/Sao_Paulo" },
                            )}
                          </div>
                          {item.countedByName && (
                            <div>{item.countedByName}</div>
                          )}
                        </div>
                      ) : (
                        <Badge tone="warning">Nunca revisado</Badge>
                      )}
                    </td>
                    <td className="px-3 py-3 text-center">
                      <input
                        type="checkbox"
                        aria-label={`Marcar ${item.name} como conferido`}
                        checked={isReviewed || Boolean(pending)}
                        disabled={Boolean(pending)}
                        onChange={() => toggleReviewed(item.productId)}
                        className="h-4 w-4 rounded border-brand-300"
                      />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile card layout (390px) */}
      <div className="space-y-3 md:hidden">
        {visibleItems.map((item, idx) => {
          const pending = edits[item.productId];
          const inputVal = pending ? pending.rawValue : String(item.onHand);
          const fb = lineFeedback[item.productId];
          const isReviewed = reviewedSet.has(item.productId);

          return (
            <article
              key={item.productId}
              className="space-y-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold text-ink">{item.name}</h2>
                  <p className="text-xs text-ink-muted">
                    {item.categoryName}
                    {item.ean ? ` · EAN ${item.ean}` : ""}
                  </p>
                </div>
                {!item.countedAt && (
                  <Badge tone="warning">Nunca revisado</Badge>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <label className="text-xs font-medium text-ink">
                  Físico:
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    aria-label={`Estoque físico de ${item.name}`}
                    value={inputVal}
                    onChange={(e) =>
                      handleStockInputChange(
                        item.productId,
                        e.target.value,
                        item.onHand,
                        item.version,
                      )
                    }
                    onKeyDown={(e) => handleKeyDown(e, idx)}
                    className="ml-2 w-24 rounded-lg border border-brand-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-ink"
                  />
                </label>

                <span className="text-xs text-ink-muted">
                  Res. {item.reserved} · Disp. {item.available}
                </span>

                <label className="inline-flex items-center gap-1.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={isReviewed || Boolean(pending)}
                    disabled={Boolean(pending)}
                    onChange={() => toggleReviewed(item.productId)}
                  />
                  Conferido
                </label>
              </div>

              {fb && (
                <p
                  className={`text-xs ${
                    fb.status === "ok" ? "text-amber-800" : "text-red-700"
                  }`}
                >
                  {fb.message}
                </p>
              )}
            </article>
          );
        })}
      </div>

      {/* Cursor pagination */}
      <div className="flex items-center justify-between">
        <div>
          {initialFilters.hasCursor && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                router.push(
                  buildUrl({ cursorName: undefined, cursorId: undefined }),
                )
              }
            >
              ← Primeira página
            </Button>
          )}
        </div>
        <div>
          {pageData.nextCursor && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                router.push(
                  buildUrl({
                    cursorName: pageData.nextCursor!.name,
                    cursorId: pageData.nextCursor!.id,
                  }),
                )
              }
            >
              Próxima página →
            </Button>
          )}
        </div>
      </div>

      {/* Fixed bottom save bar */}
      {pendingCount > 0 && (
        <div
          role="region"
          aria-label="Alterações pendentes de estoque"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-brand-300 bg-white px-4 py-3 shadow-lg"
        >
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-semibold text-ink">
              {pendingCount} alteração(ões) pendente(s) em{" "}
              {selectedUnit.shortName}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={discardAll}
              >
                Descartar
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={saving}
                onClick={handleSaveAll}
              >
                {saving ? "Salvando..." : "Salvar todos"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
