"use client";

import { useActionState } from "react";
import { Button, FormField, Input, Toast } from "@/app/_ui";
import type { Result } from "@/lib/result";
import type { BrandDto } from "@/modules/catalog/dto";
import {
  createBrandAction,
  deleteBrandAction,
  updateBrandAction,
} from "./actions";

type UiState<T> = Result<T, { code: string; message: string }> | null;

export function BrandsConsole({ brands }: { brands: BrandDto[] }) {
  const [createState, createAction, createPending] = useActionState<
    UiState<BrandDto>,
    FormData
  >(createBrandAction, null);

  const [updateState, updateAction, updatePending] = useActionState<
    UiState<BrandDto>,
    FormData
  >(updateBrandAction, null);

  const [deleteState, deleteAction, deletePending] = useActionState<
    UiState<{ deletedId: string }>,
    FormData
  >(deleteBrandAction, null);

  return (
    <div className="space-y-6">
      <form
        action={createAction}
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
      >
        <h2 className="font-display text-lg font-bold text-ink">Nova marca</h2>

        {createState?.ok === false && (
          <Toast tone="danger" message={createState.error.message} />
        )}
        {createState?.ok === true && (
          <Toast tone="brand" message="Marca criada com sucesso." />
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <FormField id="brand-name" label="Nome da marca">
              <Input
                id="brand-name"
                name="name"
                required
                minLength={2}
                maxLength={120}
                placeholder="Ex.: La Roche-Posay"
              />
            </FormField>
          </div>
          <Button type="submit" disabled={createPending}>
            {createPending ? "Criando..." : "Criar marca"}
          </Button>
        </div>
      </form>

      <div className="space-y-3 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Marcas cadastradas ({brands.length})
        </h2>

        {updateState?.ok === false && (
          <Toast tone="danger" message={updateState.error.message} />
        )}
        {deleteState?.ok === false && (
          <Toast tone="danger" message={deleteState.error.message} />
        )}

        {brands.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhuma marca cadastrada ainda.
          </p>
        ) : (
          <ul className="divide-y divide-brand-100">
            {brands.map((b) => (
              <li
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <form
                  action={updateAction}
                  className="flex flex-1 flex-wrap items-center gap-2"
                >
                  <input type="hidden" name="brandId" value={b.id} />
                  <Input
                    name="name"
                    defaultValue={b.name}
                    required
                    className="max-w-xs"
                  />
                  <span className="text-xs text-ink-muted">{b.slug}</span>
                  <Button type="submit" size="sm" disabled={updatePending}>
                    Salvar
                  </Button>
                </form>

                <form action={deleteAction}>
                  <input type="hidden" name="brandId" value={b.id} />
                  <Button
                    type="submit"
                    size="sm"
                    variant="ghost"
                    disabled={deletePending}
                  >
                    Remover
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
