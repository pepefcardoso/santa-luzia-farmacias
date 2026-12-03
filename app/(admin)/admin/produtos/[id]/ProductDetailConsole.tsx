"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  FormField,
  Input,
  ProductImage,
  Textarea,
  Toast,
} from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import type { Result } from "@/lib/result";
import type {
  BrandDto,
  CategoryDto,
  ProductDto,
  ProductImageDto,
} from "@/modules/catalog/dto";
import type {
  StockLevelDto,
  StockMovementDto,
} from "@/modules/inventory/dto";
import {
  archiveProductAction,
  deleteProductImageAction,
  publishProductAction,
  reorderProductImagesAction,
  setPrimaryProductImageAction,
  unarchiveProductAction,
  unpublishProductAction,
  updateProductAction,
  updateProductImageAltAction,
  updateProductPriceAction,
  updateUnitProductStockAction,
  uploadProductImagesAction,
} from "../actions";

type ProductUiState = Result<
  ProductDto & { demotedToDraft?: boolean },
  { code: string; message: string; reasons?: string[] }
> | null;

function formatCentsForInput(value: number | null): string {
  if (value === null) return "";
  return (value / 100).toFixed(2).replace(".", ",");
}

function formatIsoForDateTimeLocal(iso: string | null): string {
  if (!iso) return "";
  return iso.slice(0, 16);
}

export function ProductDetailConsole({
  product,
  categories,
  brands,
  images,
  stockLevels,
  movementsByUnit,
  canEditPrice,
  canPublish,
}: {
  product: ProductDto;
  categories: CategoryDto[];
  brands: BrandDto[];
  images: ProductImageDto[];
  stockLevels: StockLevelDto[];
  movementsByUnit: Record<string, StockMovementDto[]>;
  canEditPrice: boolean;
  canPublish: boolean;
}) {
  const [activeTab, setActiveTab] = useState<"dados" | "imagens" | "estoque">(
    "dados",
  );

  const [editState, editAction, editPending] = useActionState<
    ProductUiState,
    FormData
  >(updateProductAction, null);

  const [priceState, priceAction, pricePending] = useActionState<
    ProductUiState,
    FormData
  >(updateProductPriceAction, null);

  const [publishState, publishAction, publishPending] = useActionState<
    ProductUiState,
    FormData
  >(publishProductAction, null);

  const [unpublishState, unpublishAction, unpublishPending] = useActionState<
    ProductUiState,
    FormData
  >(unpublishProductAction, null);

  const [archiveState, archiveAction, archivePending] = useActionState<
    ProductUiState,
    FormData
  >(archiveProductAction, null);

  const [unarchiveState, unarchiveAction, unarchivePending] = useActionState<
    ProductUiState,
    FormData
  >(unarchiveProductAction, null);

  const statusFeedback =
    publishState ?? unpublishState ?? archiveState ?? unarchiveState;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-xl font-bold text-ink">
              {product.name}
            </h1>
            <Badge
              tone={
                product.status === "published"
                  ? "brand"
                  : product.status === "archived"
                    ? "danger"
                    : product.status === "quarantined"
                      ? "warning"
                      : "neutral"
              }
            >
              {product.status === "published"
                ? "Publicado"
                : product.status === "archived"
                  ? "Arquivado"
                  : product.status === "quarantined"
                    ? "Quarentena"
                    : "Rascunho"}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            Slug: <code>{product.slug}</code>
            {product.publishedOnce ? " (imutável após publicação)" : ""} · Preço
            atual: <strong>{formatBrl(cents(product.priceCents))}</strong>
          </p>
        </div>

        {canPublish && (
          <div className="flex flex-wrap gap-2">
            {product.status === "draft" && (
              <form action={publishAction}>
                <input type="hidden" name="productId" value={product.id} />
                <Button type="submit" disabled={publishPending}>
                  {publishPending ? "Publicando..." : "Publicar"}
                </Button>
              </form>
            )}

            {product.status === "published" && (
              <form action={unpublishAction}>
                <input type="hidden" name="productId" value={product.id} />
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={unpublishPending}
                >
                  {unpublishPending ? "Despublicando..." : "Despublicar"}
                </Button>
              </form>
            )}

            {product.status !== "archived" ? (
              <form action={archiveAction}>
                <input type="hidden" name="productId" value={product.id} />
                <Button
                  type="submit"
                  variant="danger"
                  disabled={archivePending}
                >
                  {archivePending ? "Arquivando..." : "Arquivar"}
                </Button>
              </form>
            ) : (
              <form action={unarchiveAction}>
                <input type="hidden" name="productId" value={product.id} />
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={unarchivePending}
                >
                  {unarchivePending
                    ? "Desarquivando..."
                    : "Desarquivar (voltar a rascunho)"}
                </Button>
              </form>
            )}
          </div>
        )}
      </div>

      {statusFeedback?.ok === false && (
        <Toast tone="danger" message={statusFeedback.error.message} />
      )}
      {statusFeedback?.ok === true && (
        <Toast tone="brand" message="Status do produto atualizado." />
      )}

      <nav
        aria-label="Abas do produto"
        className="flex flex-wrap gap-2 border-b border-brand-200 pb-3"
      >
        <button
          type="button"
          onClick={() => setActiveTab("dados")}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${
            activeTab === "dados"
              ? "bg-brand-700 text-white"
              : "bg-white text-ink hover:bg-brand-50"
          }`}
        >
          Dados
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("imagens")}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${
            activeTab === "imagens"
              ? "bg-brand-700 text-white"
              : "bg-white text-ink hover:bg-brand-50"
          }`}
        >
          Imagens ({images.length}/8)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("estoque")}
          className={`rounded-lg px-3.5 py-2 text-sm font-semibold ${
            activeTab === "estoque"
              ? "bg-brand-700 text-white"
              : "bg-white text-ink hover:bg-brand-50"
          }`}
        >
          Estoque ({stockLevels.length})
        </button>
      </nav>

      {activeTab === "dados" && (
        <div className="space-y-6">
          <form
            action={editAction}
            className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
          >
            <h2 className="font-display text-lg font-bold text-ink">
              Informações editoriais
            </h2>

            {editState?.ok === false && (
              <Toast tone="danger" message={editState.error.message} />
            )}
            {editState?.ok === true && (
              <Toast
                tone={editState.value.demotedToDraft ? "danger" : "brand"}
                message={
                  editState.value.demotedToDraft
                    ? "Dados salvos. O produto voltou para rascunho para nova revisão antes de publicar."
                    : "Dados do produto atualizados com sucesso."
                }
              />
            )}

            <input type="hidden" name="productId" value={product.id} />

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <FormField id="edit-name" label="Nome do produto">
                  <Input
                    id="edit-name"
                    name="name"
                    defaultValue={product.name}
                    required
                    minLength={3}
                    maxLength={200}
                  />
                </FormField>
              </div>

              <div>
                <label
                  htmlFor="edit-category"
                  className="block text-sm font-medium text-ink"
                >
                  Categoria
                </label>
                <select
                  id="edit-category"
                  name="categoryId"
                  defaultValue={product.categoryId}
                  required
                  className="mt-1 w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
                >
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
                  htmlFor="edit-brand"
                  className="block text-sm font-medium text-ink"
                >
                  Marca
                </label>
                <select
                  id="edit-brand"
                  name="brandId"
                  defaultValue={product.brandId ?? ""}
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

              <FormField id="edit-ean" label="EAN / GTIN">
                <Input
                  id="edit-ean"
                  name="ean"
                  inputMode="numeric"
                  defaultValue={product.ean ?? ""}
                />
              </FormField>

              <FormField id="edit-sku" label="SKU">
                <Input
                  id="edit-sku"
                  name="sku"
                  defaultValue={product.sku ?? ""}
                />
              </FormField>

              <FormField id="edit-trier" label="Código Trier">
                <Input
                  id="edit-trier"
                  name="trierCode"
                  type="number"
                  min={1}
                  step={1}
                  defaultValue={product.trierCode ?? ""}
                />
              </FormField>

              <FormField id="edit-max-cart" label="Máximo por carrinho">
                <Input
                  id="edit-max-cart"
                  name="maxPerCart"
                  type="number"
                  min={1}
                  max={99}
                  defaultValue={product.maxPerCart}
                />
              </FormField>
            </div>

            <FormField
              id="edit-description"
              label="Descrição (texto puro; quebras de linha viram parágrafos)"
            >
              <Textarea
                id="edit-description"
                name="description"
                rows={5}
                defaultValue={product.description}
              />
            </FormField>

            <div className="flex justify-end">
              <Button type="submit" disabled={editPending}>
                {editPending ? "Salvando..." : "Salvar dados"}
              </Button>
            </div>
          </form>

          {canEditPrice && (
            <form
              action={priceAction}
              className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
            >
              <div>
                <h2 className="font-display text-lg font-bold text-ink">
                  Preço e promoção
                </h2>
                <p className="mt-1 text-sm text-ink-muted">
                  Alterações de preço exigem perfil gerente ou administrador e
                  são registradas na auditoria com valores antes/depois.
                </p>
              </div>

              {priceState?.ok === false && (
                <Toast tone="danger" message={priceState.error.message} />
              )}
              {priceState?.ok === true && (
                <Toast tone="brand" message="Preço atualizado com sucesso." />
              )}

              <input type="hidden" name="productId" value={product.id} />

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="price-brl" label="Preço normal (R$)">
                  <Input
                    id="price-brl"
                    name="priceBrl"
                    defaultValue={formatCentsForInput(product.priceCents)}
                    placeholder="29,90"
                    required
                  />
                </FormField>

                <FormField
                  id="promo-price-brl"
                  label="Preço promocional (R$, opcional)"
                >
                  <Input
                    id="promo-price-brl"
                    name="promoPriceBrl"
                    defaultValue={formatCentsForInput(product.promoPriceCents)}
                    placeholder="24,90"
                  />
                </FormField>

                <FormField
                  id="promo-starts"
                  label="Início da promoção (opcional)"
                >
                  <Input
                    id="promo-starts"
                    name="promoStartsAt"
                    type="datetime-local"
                    defaultValue={formatIsoForDateTimeLocal(
                      product.promoStartsAt,
                    )}
                  />
                </FormField>

                <FormField id="promo-ends" label="Fim da promoção (opcional)">
                  <Input
                    id="promo-ends"
                    name="promoEndsAt"
                    type="datetime-local"
                    defaultValue={formatIsoForDateTimeLocal(
                      product.promoEndsAt,
                    )}
                  />
                </FormField>
              </div>

              <div className="flex justify-end">
                <Button type="submit" disabled={pricePending}>
                  {pricePending ? "Salvando preço..." : "Salvar preço"}
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {activeTab === "imagens" && (
        <ProductImagesTab product={product} images={images} />
      )}

      {activeTab === "estoque" && (
        <ProductStockTab
          product={product}
          stockLevels={stockLevels}
          movementsByUnit={movementsByUnit}
        />
      )}
    </div>
  );
}

type ImageListUiState = Result<
  ProductImageDto[],
  { code: string; message: string }
> | null;
type ImageSingleUiState = Result<
  ProductImageDto,
  { code: string; message: string }
> | null;
type ImageDeleteUiState = Result<
  { deletedId: string },
  { code: string; message: string }
> | null;

function ProductImagesTab({
  product,
  images,
}: {
  product: ProductDto;
  images: ProductImageDto[];
}) {
  const router = useRouter();
  const [uploadPending, setUploadPending] = useState(false);
  const [uploadFeedback, setUploadFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);

  async function handleSequentialUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fileInput = form.elements.namedItem("file") as HTMLInputElement | null;
    const altInput = form.elements.namedItem("alt") as HTMLInputElement | null;
    const selected = fileInput?.files ? Array.from(fileInput.files) : [];

    if (selected.length === 0) {
      setUploadFeedback({
        tone: "danger",
        message: "Selecione pelo menos uma imagem.",
      });
      return;
    }

    const remainingSlots = Math.max(0, 8 - images.length);
    if (selected.length > remainingSlots) {
      setUploadFeedback({
        tone: "danger",
        message: `Você pode enviar no máximo ${remainingSlots} imagem(ns) para este produto.`,
      });
      return;
    }

    setUploadPending(true);
    setUploadFeedback(null);
    let uploadedCount = 0;

    try {
      for (const file of selected) {
        const fd = new FormData();
        fd.set("productId", product.id);
        fd.set("alt", altInput?.value ?? product.name);
        fd.append("file", file);

        const res = await uploadProductImagesAction(fd);
        if (!res.ok) {
          setUploadFeedback({
            tone: "danger",
            message: res.error.message,
          });
          if (uploadedCount > 0) {
            router.refresh();
          }
          return;
        }
        uploadedCount += 1;
      }

      form.reset();
      setUploadFeedback({
        tone: "brand",
        message: `${uploadedCount} imagem(ns) enviada(s) com sucesso.`,
      });
      router.refresh();
    } finally {
      setUploadPending(false);
    }
  }

  const [primaryState, primaryAction, primaryPending] = useActionState<
    ImageSingleUiState,
    FormData
  >(setPrimaryProductImageAction, null);

  const [altState, altAction, altPending] = useActionState<
    ImageSingleUiState,
    FormData
  >(updateProductImageAltAction, null);

  const [reorderState, reorderAction, reorderPending] = useActionState<
    ImageListUiState,
    FormData
  >(reorderProductImagesAction, null);

  const [deleteState, deleteAction, deletePending] = useActionState<
    ImageDeleteUiState,
    FormData
  >(deleteProductImageAction, null);

  const buildSwappedIds = (idxA: number, idxB: number): string => {
    const next = images.map((img) => img.id);
    const tmp = next[idxA];
    next[idxA] = next[idxB]!;
    next[idxB] = tmp!;
    return JSON.stringify(next);
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSequentialUpload}
        className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm"
      >
        <div>
          <h2 className="font-display text-lg font-bold text-ink">
            Enviar imagens ({images.length}/8)
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            JPEG, PNG ou WebP (até 5 MB cada, enviadas uma por vez em sequência,
            máximo 8 no total). Metadados EXIF são removidos automaticamente.
          </p>
        </div>

        {uploadFeedback && (
          <Toast tone={uploadFeedback.tone} message={uploadFeedback.message} />
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="product-images-files"
              className="block text-sm font-medium text-ink"
            >
              Arquivos de imagem
            </label>
            <input
              id="product-images-files"
              name="file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              required
              disabled={images.length >= 8}
              className="mt-1 block w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm text-ink"
            />
          </div>

          <FormField
            id="product-images-alt"
            label="Texto alternativo (alt, padrão = nome do produto)"
          >
            <Input
              id="product-images-alt"
              name="alt"
              defaultValue={product.name}
              maxLength={200}
            />
          </FormField>
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={uploadPending || images.length >= 8}>
            {uploadPending ? "Processando..." : "Enviar imagens"}
          </Button>
        </div>
      </form>

      {primaryState?.ok === false && (
        <Toast tone="danger" message={primaryState.error.message} />
      )}
      {altState?.ok === false && (
        <Toast tone="danger" message={altState.error.message} />
      )}
      {reorderState?.ok === false && (
        <Toast tone="danger" message={reorderState.error.message} />
      )}
      {deleteState?.ok === false && (
        <Toast tone="danger" message={deleteState.error.message} />
      )}

      <div className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
        <h2 className="font-display text-lg font-bold text-ink">
          Galeria do produto
        </h2>

        {images.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Nenhuma imagem cadastrada. Adicione ao menos 1 imagem para publicar
            este produto.
          </p>
        ) : (
          <ul className="divide-y divide-brand-100">
            {images.map((img, idx) => (
              <li
                key={img.id}
                className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center"
              >
                <div className="h-24 w-24 shrink-0 overflow-hidden rounded-lg border border-brand-100 bg-surface-muted">
                  <ProductImage
                    storageKey={img.storageKey}
                    alt={img.alt}
                    width={img.width}
                    height={img.height}
                    sizes="96px"
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {img.isPrimary ? (
                      <Badge tone="brand">Principal</Badge>
                    ) : (
                      <Badge tone="neutral">Posição {idx + 1}</Badge>
                    )}
                    <span className="text-xs text-ink-muted">
                      {img.width} × {img.height} px
                    </span>
                  </div>

                  <form
                    action={altAction}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <input type="hidden" name="productId" value={product.id} />
                    <input type="hidden" name="imageId" value={img.id} />
                    <Input
                      name="alt"
                      aria-label={`Texto alternativo da imagem ${idx + 1}`}
                      defaultValue={img.alt}
                      required
                      maxLength={200}
                      className="max-w-md"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant="secondary"
                      disabled={altPending}
                    >
                      Salvar alt
                    </Button>
                  </form>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {idx > 0 && (
                    <form action={reorderAction}>
                      <input
                        type="hidden"
                        name="productId"
                        value={product.id}
                      />
                      <input
                        type="hidden"
                        name="imageIdsJson"
                        value={buildSwappedIds(idx, idx - 1)}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="ghost"
                        aria-label={`Mover imagem ${idx + 1} para cima`}
                        disabled={reorderPending}
                      >
                        ↑
                      </Button>
                    </form>
                  )}

                  {idx < images.length - 1 && (
                    <form action={reorderAction}>
                      <input
                        type="hidden"
                        name="productId"
                        value={product.id}
                      />
                      <input
                        type="hidden"
                        name="imageIdsJson"
                        value={buildSwappedIds(idx, idx + 1)}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="ghost"
                        aria-label={`Mover imagem ${idx + 1} para baixo`}
                        disabled={reorderPending}
                      >
                        ↓
                      </Button>
                    </form>
                  )}

                  {!img.isPrimary && (
                    <form action={primaryAction}>
                      <input
                        type="hidden"
                        name="productId"
                        value={product.id}
                      />
                      <input type="hidden" name="imageId" value={img.id} />
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        disabled={primaryPending}
                      >
                        Definir principal
                      </Button>
                    </form>
                  )}

                  <form action={deleteAction}>
                    <input type="hidden" name="productId" value={product.id} />
                    <input type="hidden" name="imageId" value={img.id} />
                    <Button
                      type="submit"
                      size="sm"
                      variant="danger"
                      disabled={deletePending}
                    >
                      Remover
                    </Button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

type StockUpdateUiState = Result<
  { unitId: string; after: number; version: number },
  { code: string; message: string }
> | null;

function ProductStockTab({
  product,
  stockLevels,
  movementsByUnit,
}: {
  product: ProductDto;
  stockLevels: StockLevelDto[];
  movementsByUnit: Record<string, StockMovementDto[]>;
}) {
  if (stockLevels.length === 0) {
    return (
      <div className="rounded-xl border border-brand-200 bg-white p-6 text-sm text-ink-muted shadow-sm">
        Você não possui unidades autorizadas para visualizar ou editar estoque.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {stockLevels.map((level) => (
        <UnitStockCard
          key={level.unitId}
          productId={product.id}
          level={level}
          movements={movementsByUnit[level.unitId] ?? []}
        />
      ))}
    </div>
  );
}

function UnitStockCard({
  productId,
  level,
  movements,
}: {
  productId: string;
  level: StockLevelDto;
  movements: StockMovementDto[];
}) {
  const [state, action, pending] = useActionState<StockUpdateUiState, FormData>(
    updateUnitProductStockAction,
    null,
  );

  return (
    <section className="space-y-4 rounded-xl border border-brand-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-ink">
            {level.unitName}
          </h2>
          <p className="text-xs text-ink-muted">
            Físico: <strong>{level.onHand}</strong> · Reservado:{" "}
            <strong>{level.reserved}</strong> · Disponível:{" "}
            <strong>{level.available}</strong> · Versão: {level.version}
          </p>
        </div>
        <Badge tone={level.available > 0 ? "brand" : "warning"}>
          {level.available > 0 ? "Com saldo" : "Zerado"}
        </Badge>
      </div>

      {state?.ok === false && (
        <Toast tone="danger" message={state.error.message} />
      )}
      {state?.ok === true && (
        <Toast
          tone="brand"
          message={`Estoque atualizado para ${state.value.after} unidade(s).`}
        />
      )}

      <form action={action} className="grid gap-3 sm:grid-cols-3">
        <input type="hidden" name="unitId" value={level.unitId} />
        <input type="hidden" name="productId" value={productId} />
        <input type="hidden" name="expectedVersion" value={level.version} />

        <FormField
          id={`stock-on-hand-${level.unitId}`}
          label="Novo estoque físico"
        >
          <Input
            id={`stock-on-hand-${level.unitId}`}
            name="newOnHand"
            type="number"
            min={0}
            step={1}
            defaultValue={level.onHand}
            required
          />
        </FormField>

        <FormField
          id={`stock-note-${level.unitId}`}
          label="Observação (opcional)"
        >
          <Input
            id={`stock-note-${level.unitId}`}
            name="note"
            maxLength={200}
            placeholder="Ex.: Contagem de prateleira"
          />
        </FormField>

        <div className="flex items-end">
          <Button type="submit" disabled={pending}>
            {pending ? "Salvando..." : "Atualizar estoque"}
          </Button>
        </div>
      </form>

      {movements.length > 0 && (
        <div className="border-t border-brand-100 pt-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
            Últimos movimentos ({movements.length})
          </h3>
          <ul className="mt-2 divide-y divide-brand-100 text-xs">
            {movements.map((m) => (
              <li
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-2 py-1.5"
              >
                <span>
                  <strong>
                    {m.before} → {m.after}
                  </strong>{" "}
                  ({m.delta >= 0 ? `+${m.delta}` : m.delta}) ·{" "}
                  <span className="text-ink-muted">{m.reason}</span>
                  {m.note ? ` — ${m.note}` : ""}
                </span>
                <span className="text-ink-muted">
                  {new Date(m.createdAt).toLocaleString("pt-BR", {
                    timeZone: "America/Sao_Paulo",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
