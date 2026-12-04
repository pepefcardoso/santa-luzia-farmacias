"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import { Button, FormField, Input, Textarea, Toast } from "@/app/_ui";
import type { Result } from "@/lib/result";
import type { BrandDto, CategoryDto, ProductDto } from "@/modules/catalog/dto";
import { createProductAction } from "../actions";

type UiState = Result<ProductDto, { code: string; message: string }> | null;

export function NewProductForm({
  categories,
  brands,
}: {
  categories: CategoryDto[];
  brands: BrandDto[];
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<UiState, FormData>(
    createProductAction,
    null,
  );

  useEffect(() => {
    if (state?.ok) {
      router.push(`/admin/produtos/${state.value.id}`);
    }
  }, [state, router]);

  return (
    <form
      action={action}
      className="space-y-5 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
    >
      <div>
        <h2 className="font-display text-lg font-bold text-ink">
          Dados básicos do produto
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          O produto nasce como rascunho com preço R$ 0,00. O preço é definido na
          próxima etapa por gerente ou administrador.
        </p>
      </div>

      {state?.ok === false && (
        <Toast tone="danger" message={state.error.message} />
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormField id="prod-name" label="Nome do produto">
            <Input
              id="prod-name"
              name="name"
              required
              minLength={3}
              maxLength={200}
              placeholder="Ex.: Shampoo Hidratante 400 ml"
            />
          </FormField>
        </div>

        <div>
          <label
            htmlFor="prod-category"
            className="block text-sm font-medium text-ink"
          >
            Categoria
          </label>
          <select
            id="prod-category"
            name="categoryId"
            required
            className="mt-1 w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
          >
            <option value="">Selecione...</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.sellable ? "" : " (não vendável)"}
                {c.requiresReview ? " · revisão RT" : ""}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="prod-brand"
            className="block text-sm font-medium text-ink"
          >
            Marca (opcional)
          </label>
          <select
            id="prod-brand"
            name="brandId"
            className="mt-1 w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
          >
            <option value="">Sem marca</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>

        <FormField id="prod-ean" label="EAN / GTIN (opcional)">
          <Input
            id="prod-ean"
            name="ean"
            inputMode="numeric"
            placeholder="8, 12, 13 ou 14 dígitos"
          />
        </FormField>

        <FormField id="prod-sku" label="SKU interno (opcional)">
          <Input id="prod-sku" name="sku" maxLength={64} />
        </FormField>

        <FormField id="prod-trier" label="Código Trier (opcional)">
          <Input
            id="prod-trier"
            name="trierCode"
            type="number"
            min={1}
            step={1}
          />
        </FormField>

        <FormField id="prod-max-cart" label="Máximo por carrinho">
          <Input
            id="prod-max-cart"
            name="maxPerCart"
            type="number"
            min={1}
            max={99}
            defaultValue={10}
          />
        </FormField>
      </div>

      <FormField
        id="prod-description"
        label="Descrição (texto puro — sem HTML; mínimo 30 caracteres para publicar)"
      >
        <Textarea
          id="prod-description"
          name="description"
          rows={5}
          placeholder="Descreva características cosméticas, volume, modo de uso..."
        />
      </FormField>

      <div className="flex items-center justify-end gap-3">
        <Link
          href="/admin/produtos"
          className="rounded-lg border border-brand-200 bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-brand-50"
        >
          Cancelar
        </Link>
        <Button type="submit" disabled={pending}>
          {pending ? "Criando..." : "Criar rascunho"}
        </Button>
      </div>
    </form>
  );
}
