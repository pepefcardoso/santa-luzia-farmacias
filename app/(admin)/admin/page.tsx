import Link from "next/link";
import { redirect } from "next/navigation";
import { Badge } from "@/app/_ui";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { getAdminOrderUnitCounters } from "@/modules/orders/queries";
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

  const [unitProfiles, orderCounters] = await Promise.all([
    visibleUnitIds.length > 0
      ? listUnitProfiles({ unitIds: visibleUnitIds })
      : Promise.resolve([]),
    visibleUnitIds.length > 0
      ? getAdminOrderUnitCounters(actor, visibleUnitIds)
      : Promise.resolve([]),
  ]);

  const countersByUnit = new Map(orderCounters.map((c) => [c.unitId, c]));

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
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-ink">
                Pedidos da unidade
              </h2>
              <Link
                href="/admin/pedidos"
                className="text-xs font-semibold text-brand-700 hover:underline"
              >
                Abrir painel →
              </Link>
            </div>

            {unitProfiles.length === 0 ? (
              <p className="mt-2 text-sm text-ink-muted">
                Nenhuma unidade vinculada ao seu perfil.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-brand-100">
                {unitProfiles.map((u) => {
                  const counts = countersByUnit.get(u.unitId) ?? {
                    unitId: u.unitId,
                    pendingCount: 0,
                    preparingCount: 0,
                  };
                  return (
                    <li
                      key={u.unitId}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                    >
                      <span className="text-sm font-semibold text-ink">
                        {u.shortName}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href="/admin/pedidos?aba=pending">
                          <Badge
                            tone={
                              counts.pendingCount > 0 ? "danger" : "neutral"
                            }
                          >
                            Novos: {counts.pendingCount}
                          </Badge>
                        </Link>
                        <Link href="/admin/pedidos?aba=preparing">
                          <Badge
                            tone={
                              counts.preparingCount > 0 ? "brand" : "neutral"
                            }
                          >
                            Em separação: {counts.preparingCount}
                          </Badge>
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </article>

          <article className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-ink">
                Revisão de estoque
              </h2>
              <Link
                href="/admin/estoque/revisao"
                className="text-xs font-semibold text-brand-700 hover:underline"
              >
                Abrir revisão →
              </Link>
            </div>
            <p className="mt-2 text-sm text-ink-muted">
              Confira e atualize os saldos físicos por unidade para manter a
              disponibilidade da vitrine precisa.
            </p>
          </article>
        </section>
      </div>
    </AdminShell>
  );
}
