import { redirect } from "next/navigation";
import { Badge } from "@/app/_ui";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { listUnitProfiles } from "@/modules/settings/queries";
import { AdminShell } from "./AdminShell";
import { UnitKillSwitchCard } from "./UnitKillSwitchCard";

export const dynamic = "force-dynamic";

export default async function AdminHomePage() {
  const state = await getStaffSessionState();

  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin");
  }

  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const unitState = await resolveActiveAdminUnit(actor);
  const activeUnit = unitState.units.find(
    (u) => u.id === unitState.activeUnitId,
  );

  const visibleUnitIds = unitState.activeUnitId
    ? [unitState.activeUnitId]
    : unitState.units.map((u) => u.id);
  const unitProfiles =
    visibleUnitIds.length > 0
      ? await listUnitProfiles({ unitIds: visibleUnitIds })
      : [];

  return (
    <AdminShell actor={actor} unitState={unitState} currentPath="/admin">
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Olá, {actor.name}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Escopo ativo:{" "}
            <strong className="text-ink">
              {activeUnit ? activeUnit.name : "Todas as unidades"}
            </strong>
          </p>
        </div>

        <UnitKillSwitchCard units={unitProfiles} />

        <section
          aria-label="Resumo operacional"
          className="grid gap-4 sm:grid-cols-2"
        >
          <article className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-ink">
                Pedidos da unidade
              </h2>
              <Badge tone="neutral">Fase 3a</Badge>
            </div>
            <p className="mt-2 text-sm text-ink-muted">
              A fila de confirmação e retirada aparecerá aqui assim que o módulo
              de pedidos for ativado.
            </p>
          </article>

          <article className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-ink">
                Revisão de estoque
              </h2>
              <Badge tone="neutral">Fase 2</Badge>
            </div>
            <p className="mt-2 text-sm text-ink-muted">
              O painel de ajustes e saldos por unidade será exibido aqui após a
              publicação do catálogo.
            </p>
          </article>
        </section>
      </div>
    </AdminShell>
  );
}
