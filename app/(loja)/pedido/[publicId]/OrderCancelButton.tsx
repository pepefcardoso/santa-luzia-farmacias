"use client";

import { useActionState } from "react";
import { Button, Toast } from "@/app/_ui";
import type { Result } from "@/lib/result";
import { cancelOrderByViewerAction } from "./actions";

type CancelUiState = Result<
  { status: string },
  { code: string; message: string }
> | null;

export function OrderCancelButton({ publicId }: { publicId: string }) {
  const [state, action, pending] = useActionState<CancelUiState, FormData>(
    cancelOrderByViewerAction as (
      prev: CancelUiState,
      formData: FormData,
    ) => Promise<CancelUiState>,
    null,
  );

  return (
    <div className="space-y-3">
      {state?.ok === false && (
        <Toast tone="danger" message={state.error.message} />
      )}
      {state?.ok === true && (
        <Toast tone="brand" message="Pedido cancelado com sucesso." />
      )}
      <form action={action}>
        <input type="hidden" name="publicId" value={publicId} />
        <Button type="submit" variant="danger" disabled={pending}>
          {pending ? "Cancelando..." : "Cancelar pedido"}
        </Button>
      </form>
    </div>
  );
}
