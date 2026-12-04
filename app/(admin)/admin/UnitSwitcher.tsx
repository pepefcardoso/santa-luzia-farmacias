"use client";

import { useActionState } from "react";
import { Select } from "@/app/_ui";
import type { ActiveAdminUnitDto } from "@/modules/identity/dto";
import { selectUnitAction } from "./conta/actions";

export function UnitSwitcher({ unitState }: { unitState: ActiveAdminUnitDto }) {
  const [, formAction, isPending] = useActionState(selectUnitAction, null);
  const currentValue = unitState.activeUnitId ?? "all";

  if (!unitState.canViewAllUnits && unitState.units.length <= 1) {
    return (
      <span className="rounded-lg border border-brand-200 bg-surface px-3 py-1.5 text-xs font-semibold text-ink">
        {unitState.units[0]?.shortName ?? "Sem unidade"}
      </span>
    );
  }

  return (
    <form action={formAction} className="flex items-center gap-2">
      <label htmlFor="admin-unit-select" className="sr-only">
        Selecionar unidade
      </label>
      <Select
        id="admin-unit-select"
        name="unitId"
        defaultValue={currentValue}
        disabled={isPending}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="w-auto min-w-36 py-1.5 text-xs font-semibold"
      >
        {unitState.canViewAllUnits ? (
          <option value="all">Todas as unidades</option>
        ) : null}
        {unitState.units.map((u) => (
          <option key={u.id} value={u.id}>
            {u.shortName}
          </option>
        ))}
      </Select>
    </form>
  );
}
