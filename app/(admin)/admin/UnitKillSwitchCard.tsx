"use client";

import { useActionState, useState } from "react";
import { Badge, Button, Dialog, FormField, Input, Toast } from "@/app/_ui";
import type { Result } from "@/lib/result";
import type { UnitProfileDto } from "@/modules/settings/dto";
import { toggleUnitKillSwitchAction } from "./actions";

type KillSwitchState = Result<
  { unitId: string; temporarilyClosed: boolean },
  { code: string; message: string }
> | null;

interface UnitKillSwitchCardProps {
  units: readonly UnitProfileDto[];
}

export function UnitKillSwitchCard({ units }: UnitKillSwitchCardProps) {
  const [confirmTarget, setConfirmTarget] = useState<{
    unit: UnitProfileDto;
    nextClosed: boolean;
  } | null>(null);
  const [reason, setReason] = useState("");

  const [state, action, pending] = useActionState<KillSwitchState, FormData>(
    toggleUnitKillSwitchAction,
    null,
  );

  if (units.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Controle emergencial de unidades"
      className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
    >
      <div>
        <h2 className="font-display text-base font-bold text-ink">
          Status operacional da unidade
        </h2>
        <p className="mt-0.5 text-sm text-ink-muted">
          Use em caso de imprevisto (falta de energia, sistema fora do ar ou
          fila cheia). Toda alteração é registrada na auditoria.
        </p>
      </div>

      {state?.ok === false && (
        <div className="mt-3">
          <Toast tone="danger" message={state.error.message} />
        </div>
      )}

      {state?.ok === true && (
        <div className="mt-3">
          <Toast
            tone="brand"
            message={
              state.value.temporarilyClosed
                ? "Unidade marcada como fechada temporariamente."
                : "Unidade reaberta para novos pedidos."
            }
          />
        </div>
      )}

      <div className="mt-4 divide-y divide-brand-100">
        {units.map((u) => (
          <div
            key={u.unitId}
            className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="flex items-center gap-2.5">
              <span className="text-sm font-semibold text-ink">{u.name}</span>
              {u.temporarilyClosed ? (
                <Badge tone="danger">Fechada temporariamente</Badge>
              ) : (
                <Badge tone="brand">Operação normal</Badge>
              )}
            </div>

            <Button
              type="button"
              variant={u.temporarilyClosed ? "secondary" : "danger"}
              size="sm"
              onClick={() => {
                setReason("");
                setConfirmTarget({
                  unit: u,
                  nextClosed: !u.temporarilyClosed,
                });
              }}
            >
              {u.temporarilyClosed
                ? "Reabrir unidade"
                : "Fechar unidade temporariamente"}
            </Button>
          </div>
        ))}
      </div>

      <Dialog
        open={confirmTarget !== null}
        onClose={() => setConfirmTarget(null)}
        title={
          confirmTarget?.nextClosed
            ? `Fechar ${confirmTarget.unit.shortName} temporariamente?`
            : `Reabrir ${confirmTarget?.unit.shortName ?? ""}?`
        }
      >
        {confirmTarget && (
          <form
            action={action}
            onSubmit={() => setConfirmTarget(null)}
            className="space-y-4"
          >
            <input
              type="hidden"
              name="unitId"
              value={confirmTarget.unit.unitId}
            />
            <input
              type="hidden"
              name="temporarilyClosed"
              value={String(confirmTarget.nextClosed)}
            />
            <p className="text-sm text-ink-muted">
              {confirmTarget.nextClosed
                ? "Enquanto estiver fechada temporariamente, novos pedidos online para esta unidade ficarão suspensos."
                : "A unidade voltará a aceitar pedidos conforme os horários cadastrados."}
            </p>
            <FormField id="kill-switch-reason" label="Motivo (opcional)">
              <Input
                id="kill-switch-reason"
                name="reason"
                type="text"
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ex.: instabilidade de energia"
              />
            </FormField>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setConfirmTarget(null)}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                variant={confirmTarget.nextClosed ? "danger" : "primary"}
                disabled={pending}
              >
                {confirmTarget.nextClosed
                  ? "Confirmar fechamento"
                  : "Confirmar reabertura"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </section>
  );
}
