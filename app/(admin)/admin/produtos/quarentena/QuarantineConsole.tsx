"use client";

import { useActionState } from "react";
import { Badge, Button, Toast } from "@/app/_ui";
import type { Result } from "@/lib/result";
import type { ProductDto } from "@/modules/catalog/dto";
import {
  approveQuarantinedProductAction,
  rejectQuarantinedProductAction,
} from "./actions";

type UiState = Result<ProductDto, { code: string; message: string }> | null;

export function QuarantineConsole({ items }: { items: ProductDto[] }) {
  const [approveState, approveAction, approvePending] = useActionState<
    UiState,
    FormData
  >(approveQuarantinedProductAction, null);

  const [rejectState, rejectAction, rejectPending] = useActionState<
    UiState,
    FormData
  >(rejectQuarantinedProductAction, null);

  const feedback = approveState ?? rejectState;

  return (
    <div className="space-y-4">
      {feedback?.ok === false && (
        <Toast tone="danger" message={feedback.error.message} />
      )}
      {feedback?.ok === true && (
        <Toast
          tone="brand"
          message={`Decisão registrada para "${feedback.value.name}".`}
        />
      )}

      {items.length === 0 ? (
        <div className="rounded-xl border border-brand-200 bg-white p-6 text-sm text-ink-muted shadow-sm">
          Nenhum produto em quarentena no momento.
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-ink">{item.name}</strong>
                  <Badge tone="warning">Quarentena</Badge>
                </div>
                <p className="text-xs text-ink-muted">
                  Categoria: {item.categoryName}
                  {item.ean ? ` · EAN ${item.ean}` : ""}
                  {item.sku ? ` · SKU ${item.sku}` : ""}
                </p>
                {item.quarantineReason && (
                  <p className="text-xs text-amber-900">
                    Motivo: <code>{item.quarantineReason}</code>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <form action={approveAction}>
                  <input type="hidden" name="productId" value={item.id} />
                  <Button type="submit" size="sm" disabled={approvePending}>
                    Aprovar (→ rascunho)
                  </Button>
                </form>

                <form action={rejectAction}>
                  <input type="hidden" name="productId" value={item.id} />
                  <Button
                    type="submit"
                    size="sm"
                    variant="danger"
                    disabled={rejectPending}
                  >
                    Rejeitar (→ arquivar)
                  </Button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
