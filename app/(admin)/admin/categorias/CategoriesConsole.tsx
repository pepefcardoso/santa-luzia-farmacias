"use client";

import { useActionState } from "react";
import { Badge, Button, FormField, Input, Toast } from "@/app/_ui";
import type { Result } from "@/lib/result";
import type { CategoryDto } from "@/modules/catalog/dto";
import {
  createCategoryAction,
  deleteCategoryAction,
  updateCategoryAction,
} from "./actions";

type UiState<T> = Result<T, { code: string; message: string }> | null;

export function CategoriesConsole({
  categories,
  canConfigureSellable,
}: {
  categories: CategoryDto[];
  canConfigureSellable: boolean;
}) {
  const [createState, createAction, createPending] = useActionState<
    UiState<CategoryDto>,
    FormData
  >(createCategoryAction, null);

  const [updateState, updateAction, updatePending] = useActionState<
    UiState<CategoryDto>,
    FormData
  >(updateCategoryAction, null);

  const [deleteState, deleteAction, deletePending] = useActionState<
    UiState<{ deletedId: string }>,
    FormData
  >(deleteCategoryAction, null);

  const rootCategories = categories.filter((c) => c.parentId === null);

  return (
    <div className="space-y-6">
      <form
        action={createAction}
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
      >
        <h2 className="font-display text-lg font-bold text-ink">
          Nova categoria
        </h2>

        {createState?.ok === false && (
          <Toast tone="danger" message={createState.error.message} />
        )}
        {createState?.ok === true && (
          <Toast tone="brand" message="Categoria criada com sucesso." />
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <FormField id="cat-name" label="Nome">
            <Input
              id="cat-name"
              name="name"
              required
              minLength={2}
              maxLength={120}
              placeholder="Ex.: Perfumaria"
            />
          </FormField>

          <div>
            <label
              htmlFor="cat-parent"
              className="block text-sm font-medium text-ink"
            >
              Categoria pai (máx. 2 níveis)
            </label>
            <select
              id="cat-parent"
              name="parentId"
              defaultValue=""
              className="mt-1 w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
            >
              <option value="">Nível principal</option>
              {rootCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <FormField id="cat-sort" label="Ordem">
            <Input
              id="cat-sort"
              name="sort"
              type="number"
              min={0}
              defaultValue={0}
            />
          </FormField>
        </div>

        <div className="flex flex-wrap gap-6">
          <label className="inline-flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              name="published"
              className="h-4 w-4 rounded border-brand-300"
            />
            Publicada
          </label>
          {canConfigureSellable && (
            <>
              <label className="inline-flex items-center gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  name="sellable"
                  className="h-4 w-4 rounded border-brand-300"
                />
                Vendável (allowlist ADR-006)
              </label>
              <label className="inline-flex items-center gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  name="requiresReview"
                  className="h-4 w-4 rounded border-brand-300"
                />
                Exige revisão do farmacêutico (RT)
              </label>
            </>
          )}
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={createPending}>
            {createPending ? "Criando..." : "Criar categoria"}
          </Button>
        </div>
      </form>

      <div className="space-y-3 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Categorias cadastradas ({categories.length})
        </h2>

        {updateState?.ok === false && (
          <Toast tone="danger" message={updateState.error.message} />
        )}
        {deleteState?.ok === false && (
          <Toast tone="danger" message={deleteState.error.message} />
        )}

        {categories.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhuma categoria cadastrada ainda.
          </p>
        ) : (
          <div className="divide-y divide-brand-100">
            {categories.map((cat) => (
              <div key={cat.id} className="py-4 first:pt-0 last:pb-0">
                <form
                  action={updateAction}
                  className="flex flex-wrap items-end gap-3"
                >
                  <input type="hidden" name="categoryId" value={cat.id} />
                  <input
                    type="hidden"
                    name="parentId"
                    value={cat.parentId ?? ""}
                  />

                  <div className="min-w-[180px] flex-1">
                    <label className="block text-xs font-medium text-ink-muted">
                      Nome ({cat.slug})
                    </label>
                    <Input name="name" defaultValue={cat.name} required />
                  </div>

                  <div className="w-20">
                    <label className="block text-xs font-medium text-ink-muted">
                      Ordem
                    </label>
                    <Input
                      name="sort"
                      type="number"
                      min={0}
                      defaultValue={cat.sort}
                    />
                  </div>

                  <label className="inline-flex items-center gap-1.5 pb-2 text-xs text-ink">
                    <input
                      type="checkbox"
                      name="published"
                      defaultChecked={cat.published}
                    />
                    Publicada
                  </label>

                  {canConfigureSellable ? (
                    <>
                      <label className="inline-flex items-center gap-1.5 pb-2 text-xs text-ink">
                        <input
                          type="checkbox"
                          name="sellable"
                          defaultChecked={cat.sellable}
                        />
                        Vendável
                      </label>
                      <label className="inline-flex items-center gap-1.5 pb-2 text-xs text-ink">
                        <input
                          type="checkbox"
                          name="requiresReview"
                          defaultChecked={cat.requiresReview}
                        />
                        Revisão RT
                      </label>
                    </>
                  ) : (
                    <div className="flex gap-1.5 pb-2">
                      <input
                        type="hidden"
                        name="sellable"
                        value={String(cat.sellable)}
                      />
                      <input
                        type="hidden"
                        name="requiresReview"
                        value={String(cat.requiresReview)}
                      />
                      <Badge tone={cat.sellable ? "brand" : "neutral"}>
                        {cat.sellable ? "Vendável" : "Não vendável"}
                      </Badge>
                      {cat.requiresReview && (
                        <Badge tone="warning">Revisão RT</Badge>
                      )}
                    </div>
                  )}

                  <Button type="submit" size="sm" disabled={updatePending}>
                    Salvar
                  </Button>
                </form>

                <form action={deleteAction} className="mt-2 flex justify-end">
                  <input type="hidden" name="categoryId" value={cat.id} />
                  <Button
                    type="submit"
                    size="sm"
                    variant="ghost"
                    disabled={deletePending}
                  >
                    Remover
                  </Button>
                </form>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
