"use client";

import { Button } from "@/app/_ui";

export function PrintPickingListButton() {
  return (
    <Button
      type="button"
      size="sm"
      className="min-h-[44px]"
      onClick={() => window.print()}
    >
      Imprimir lista de separação
    </Button>
  );
}
