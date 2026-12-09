"use client";

import { Button } from "@/app/_ui";

export function PrintDeliverySheetButton() {
  return (
    <Button
      type="button"
      size="sm"
      className="min-h-[44px]"
      onClick={() => window.print()}
    >
      Imprimir ficha de entrega
    </Button>
  );
}
