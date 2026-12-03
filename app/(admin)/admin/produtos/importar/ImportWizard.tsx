"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Badge, Button, Toast } from "@/app/_ui";
import type {
  CategoryDto,
  ImportBatchDto,
  ImportBatchStats,
  ImportMappingPayload,
} from "@/modules/catalog/dto";
import {
  applyImportBatchAction,
  exportImportBatchErrorsCsvAction,
  mapAndValidateImportBatchAction,
  uploadImportCsvAction,
} from "./actions";

export function ImportWizard({
  categories,
  authorizedUnits,
  savedMapping,
  recentBatches,
}: {
  categories: CategoryDto[];
  authorizedUnits: Array<{ id: string; name: string; shortName: string }>;
  savedMapping: Record<string, string>;
  recentBatches: ImportBatchDto[];
}) {
  const router = useRouter();
  const [batch, setBatch] = useState<ImportBatchDto | null>(null);
  const [distinctByCol, setDistinctByCol] = useState<Record<string, string[]>>(
    {},
  );
  const [stats, setStats] = useState<ImportBatchStats | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  // Mapping state
  const [colName, setColName] = useState(savedMapping.name ?? "");
  const [colPrice, setColPrice] = useState(savedMapping.price ?? "");
  const [colCategory, setColCategory] = useState(savedMapping.category ?? "");
  const [colEan, setColEan] = useState(savedMapping.ean ?? "");
  const [colSku, setColSku] = useState(savedMapping.sku ?? "");
  const [colTrier, setColTrier] = useState(savedMapping.trierCode ?? "");
  const [colBrand, setColBrand] = useState(savedMapping.brand ?? "");
  const [colDesc, setColDesc] = useState(savedMapping.description ?? "");
  const [colActiveIng, setColActiveIng] = useState(
    savedMapping.activeIngredient ?? "",
  );
  const [colMsReg, setColMsReg] = useState(savedMapping.msRegistration ?? "");
  const [colDept, setColDept] = useState(savedMapping.department ?? "");
  const [colTarja, setColTarja] = useState(savedMapping.tarja ?? "");
  const [categoryMap, setCategoryMap] = useState<Record<string, string>>({});
  const [updateNameDescription, setUpdateNameDescription] = useState(false);
  const [importStock, setImportStock] = useState(false);
  const [stockByUnit, setStockByUnit] = useState<Record<string, string>>({});
  const [confirmBigPriceChanges, setConfirmBigPriceChanges] = useState(false);

  async function handleUpload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fileInput = form.elements.namedItem("file") as HTMLInputElement | null;
    const file = fileInput?.files?.[0];
    if (!file) return;

    setBusy(true);
    setFeedback(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await uploadImportCsvAction(fd);
      if (!res.ok) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }

      setBatch(res.value.batch);
      setDistinctByCol(res.value.distinctValuesByColumn);
      setStats(null);

      // Auto-select saved mapping columns if present in headers
      const headers = new Set(res.value.batch.headers);
      if (!headers.has(colName)) setColName(res.value.batch.headers[0] ?? "");
      if (!headers.has(colPrice)) setColPrice(res.value.batch.headers[1] ?? "");
      if (!headers.has(colCategory))
        setColCategory(res.value.batch.headers[2] ?? "");

      setFeedback({
        tone: "brand",
        message: `Arquivo recebido (${res.value.batch.stats.totalRows ?? 0} linhas, ${res.value.batch.encoding}, delimitador "${res.value.batch.delimiter === "\t" ? "TAB" : res.value.batch.delimiter}"). Mapeie as colunas abaixo.`,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleValidate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!batch) return;

    if (importStock) {
      const confirmed = window.confirm(
        "O estoque do Trier costuma estar desatualizado. Confirma importar as colunas de estoque selecionadas?",
      );
      if (!confirmed) return;
    }

    const filteredStockByUnit: Record<string, string> = {};
    if (importStock) {
      for (const [uid, col] of Object.entries(stockByUnit)) {
        if (col) filteredStockByUnit[uid] = col;
      }
    }

    const payload: ImportMappingPayload = {
      columns: {
        name: colName,
        price: colPrice,
        category: colCategory,
        ean: colEan || null,
        sku: colSku || null,
        trierCode: colTrier || null,
        brand: colBrand || null,
        description: colDesc || null,
        activeIngredient: colActiveIng || null,
        msRegistration: colMsReg || null,
        department: colDept || null,
        tarja: colTarja || null,
        stockByUnit: filteredStockByUnit,
      },
      categoryMap,
      options: {
        updateNameDescription,
        importStock,
        confirmBigPriceChanges,
      },
    };

    setBusy(true);
    setFeedback(null);
    try {
      const res = await mapAndValidateImportBatchAction({
        batchId: batch.id,
        mapping: payload,
      });
      if (!res.ok) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setBatch(res.value.batch);
      setStats(res.value.stats);
      setFeedback({
        tone: "brand",
        message: "Validação concluída. Revise a prévia antes de aplicar.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleApply() {
    if (!batch) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await applyImportBatchAction({
        batchId: batch.id,
        confirmBigPriceChanges,
      });
      if (!res.ok) {
        setFeedback({ tone: "danger", message: res.error.message });
        return;
      }
      setBatch(res.value.batch);
      setStats(res.value.stats);
      setFeedback({
        tone: "brand",
        message: `Importação aplicada: ${res.value.stats.appliedCount ?? 0} produto(s), ${res.value.stats.quarantineCount} em quarentena, ${res.value.stats.staleCount ?? 0} pulado(s) por edição manual.`,
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadErrors(batchId: string) {
    const res = await exportImportBatchErrorsCsvAction({ batchId });
    if (!res.ok) {
      setFeedback({ tone: "danger", message: res.error.message });
      return;
    }
    const blob = new Blob([res.value.csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = res.value.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const externalCategories = colCategory
    ? (distinctByCol[colCategory] ?? [])
    : [];

  return (
    <div className="space-y-6">
      {feedback && <Toast tone={feedback.tone} message={feedback.message} />}

      {/* Step 1: Upload */}
      <form
        onSubmit={handleUpload}
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
      >
        <h2 className="font-display text-lg font-bold text-ink">
          1. Enviar arquivo CSV
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="file"
            name="file"
            accept=".csv,text/csv"
            required
            className="rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
          />
          <Button type="submit" disabled={busy}>
            {busy ? "Processando..." : "Carregar CSV"}
          </Button>
        </div>
      </form>

      {/* Step 2: Column & Category Mapping */}
      {batch && batch.status !== "applied" && (
        <form
          onSubmit={handleValidate}
          className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
        >
          <h2 className="font-display text-lg font-bold text-ink">
            2. Mapeamento de colunas e categorias
          </h2>

          <div className="grid gap-3 sm:grid-cols-3">
            {[
              { label: "Nome *", val: colName, set: setColName, req: true },
              { label: "Preço *", val: colPrice, set: setColPrice, req: true },
              {
                label: "Categoria *",
                val: colCategory,
                set: setColCategory,
                req: true,
              },
              { label: "Código Trier", val: colTrier, set: setColTrier },
              { label: "EAN / GTIN", val: colEan, set: setColEan },
              { label: "SKU", val: colSku, set: setColSku },
              { label: "Marca", val: colBrand, set: setColBrand },
              { label: "Descrição", val: colDesc, set: setColDesc },
              {
                label: "Princípio ativo (risco)",
                val: colActiveIng,
                set: setColActiveIng,
              },
              {
                label: "Registro MS (risco)",
                val: colMsReg,
                set: setColMsReg,
              },
              {
                label: "Departamento (risco)",
                val: colDept,
                set: setColDept,
              },
              { label: "Tarja (risco)", val: colTarja, set: setColTarja },
            ].map((field) => (
              <label key={field.label} className="block text-xs font-medium text-ink">
                {field.label}
                <select
                  value={field.val}
                  required={field.req}
                  onChange={(e) => field.set(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-brand-200 bg-white px-2.5 py-1.5 text-sm text-ink"
                >
                  <option value="">— Não mapear —</option>
                  {batch.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {externalCategories.length > 0 && (
            <div className="space-y-2 border-t border-brand-100 pt-4">
              <h3 className="text-sm font-semibold text-ink">
                Mapeamento de categorias ({externalCategories.length})
              </h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {externalCategories.map((ext) => (
                  <label
                    key={ext}
                    className="flex items-center justify-between gap-2 rounded-lg border border-brand-100 p-2 text-xs"
                  >
                    <span className="font-medium text-ink">{ext}</span>
                    <select
                      value={categoryMap[ext] ?? ""}
                      onChange={(e) =>
                        setCategoryMap((prev) => ({
                          ...prev,
                          [ext]: e.target.value,
                        }))
                      }
                      className="rounded border border-brand-200 bg-white px-2 py-1 text-xs text-ink"
                    >
                      <option value="">Selecione...</option>
                      <option value="__IGNORE__">Ignorar linhas</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.sellable ? "" : " (não vendável → quarentena)"}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2 border-t border-brand-100 pt-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={updateNameDescription}
                onChange={(e) => setUpdateNameDescription(e.target.checked)}
              />
              Atualizar nome e descrição de produtos já existentes
            </label>

            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={importStock}
                onChange={(e) => setImportStock(e.target.checked)}
              />
              Importar estoque (desmarcado por padrão — exige permissão na
              unidade)
            </label>

            {importStock && (
              <div className="grid gap-2 pl-6 pt-1 sm:grid-cols-2">
                {authorizedUnits.map((u) => (
                  <label key={u.id} className="block text-xs">
                    Coluna de estoque — {u.name}
                    <select
                      value={stockByUnit[u.id] ?? ""}
                      onChange={(e) =>
                        setStockByUnit((prev) => ({
                          ...prev,
                          [u.id]: e.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded border border-brand-200 bg-white px-2 py-1 text-xs"
                    >
                      <option value="">— Não importar —</option>
                      {batch.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              {busy ? "Validando..." : "Validar e gerar prévia"}
            </Button>
          </div>
        </form>
      )}

      {/* Step 3 & 4: Preview & Apply */}
      {batch && stats && (
        <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-ink">
              3. Prévia e aplicação
            </h2>
            <Badge tone={batch.status === "applied" ? "brand" : "neutral"}>
              {batch.status}
            </Badge>
          </div>

          <div className="grid gap-3 text-sm sm:grid-cols-4">
            <div className="rounded-lg bg-surface-muted/50 p-3">
              Novos: <strong>{stats.newCount}</strong>
            </div>
            <div className="rounded-lg bg-surface-muted/50 p-3">
              Atualizados: <strong>{stats.updateCount}</strong>
            </div>
            <div className="rounded-lg bg-amber-50 p-3">
              Quarentena: <strong>{stats.quarantineCount}</strong>
            </div>
            <div className="rounded-lg bg-red-50 p-3">
              Erros: <strong>{stats.errorCount}</strong>
            </div>
          </div>

          {stats.bigPriceWarningCount > 0 && batch.status === "validated" && (
            <label className="flex items-center gap-2 text-sm text-amber-900">
              <input
                type="checkbox"
                checked={confirmBigPriceChanges}
                onChange={(e) => setConfirmBigPriceChanges(e.target.checked)}
              />
              Aplicar mesmo assim os {stats.bigPriceWarningCount} item(ns) com
              variação de preço &gt; 50%
            </label>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {stats.errorCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => handleDownloadErrors(batch.id)}
              >
                Baixar CSV de erros
              </Button>
            )}
            {batch.status === "validated" && (
              <Button type="button" disabled={busy} onClick={handleApply}>
                {busy ? "Aplicando..." : "Aplicar lote"}
              </Button>
            )}
          </div>
        </section>
      )}

      {/* Recent batches */}
      {recentBatches.length > 0 && (
        <section className="space-y-3 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
          <h2 className="font-display text-base font-bold text-ink">
            Lotes recentes
          </h2>
          <ul className="divide-y divide-brand-100 text-xs">
            {recentBatches.map((b) => (
              <li
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <span>
                  <strong>{b.filename}</strong> · {b.status} ·{" "}
                  {b.stats.totalRows ?? 0} linha(s)
                </span>
                <span className="text-ink-muted">
                  {new Date(b.createdAt).toLocaleString("pt-BR", {
                    timeZone: "America/Sao_Paulo",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
