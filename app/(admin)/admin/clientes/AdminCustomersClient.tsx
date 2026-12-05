"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Badge, Button, FormField, Input, Toast } from "@/app/_ui";
import { formatDateTimeBr } from "@/lib/time";
import type { AdminCustomerListDto } from "@/modules/orders/dto";
import { searchAdminCustomersAction } from "./actions";

interface AdminCustomersClientProps {
  initialData: AdminCustomerListDto;
  activeUnitId: string | null;
}

export function AdminCustomersClient({
  initialData,
  activeUnitId,
}: AdminCustomersClientProps) {
  const [data, setData] = useState<AdminCustomerListDto>(initialData);
  const [query, setQuery] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function runSearch(nextQuery: string) {
    setErrorMessage(null);
    startTransition(async () => {
      const res = await searchAdminCustomersAction({
        query: nextQuery || undefined,
        unitId: activeUnitId ?? undefined,
      });
      if (res.ok) {
        setData(res.value);
      } else {
        setErrorMessage(res.error.message);
      }
    });
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    runSearch(query);
  }

  function handleClear() {
    setQuery("");
    runSearch("");
  }

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm sm:flex-row sm:items-end"
      >
        <div className="flex-1">
          <FormField
            id="admin-customer-search"
            label="Buscar por nome, e-mail ou telefone"
          >
            <Input
              id="admin-customer-search"
              name="query"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ex.: Maria, maria@exemplo.com ou (48) 99999-0000"
              className="min-h-11"
            />
          </FormField>
        </div>

        <div className="flex gap-2">
          <Button type="submit" disabled={isPending} className="min-h-11">
            {isPending ? "Buscando..." : "Buscar"}
          </Button>
          {query.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              onClick={handleClear}
              disabled={isPending}
              className="min-h-11"
            >
              Limpar
            </Button>
          )}
        </div>
      </form>

      {errorMessage && (
        <div role="alert">
          <Toast tone="danger" message={errorMessage} />
        </div>
      )}

      {data.truncated && (
        <div role="status">
          <Toast
            tone="brand"
            message={`Exibindo os primeiros ${data.limit} contatos de ${data.totalMatched} encontrados. Refine a busca por nome, e-mail ou telefone.`}
          />
        </div>
      )}

      {data.items.length === 0 ? (
        <div className="rounded-xl border border-brand-200 bg-white p-6 text-center text-sm text-ink-muted">
          Nenhum contato encontrado para os critérios atuais.
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Lista de clientes">
          {data.items.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold text-ink">{item.contactName}</p>
                  <Badge tone={item.customerId ? "brand" : "neutral"}>
                    {item.customerId ? "Com conta" : "Convidado"}
                  </Badge>
                </div>
                <p className="break-all text-sm text-ink-muted">
                  {item.contactEmail}
                  {item.contactPhone ? ` · ${item.contactPhone}` : ""}
                </p>
                <p className="text-xs text-ink-muted">
                  {item.orderCount}{" "}
                  {item.orderCount === 1 ? "pedido" : "pedidos"} · Último em{" "}
                  {formatDateTimeBr(new Date(item.lastOrderAt))} · Unidades:{" "}
                  {item.unitShortNames.join(", ")}
                </p>
              </div>

              <div className="shrink-0">
                <Link
                  href={`/admin/clientes/${item.id}`}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-brand-300 bg-brand-50 px-4 py-2 text-sm font-medium text-brand-800 hover:bg-brand-100"
                >
                  Ver pedidos
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
