import { redirect } from "next/navigation";
import { Badge } from "@/app/_ui";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import type { JobNameStatDto } from "@/modules/jobs/dto";
import { getAdminJobsOverview } from "@/modules/jobs/queries";
import { AdminShell } from "../../AdminShell";

export const dynamic = "force-dynamic";

const SCHEDULED_JOB_CADENCE: Readonly<Record<string, string>> = {
  "orders.expire_pending": "A cada 1 min",
  "orders.expire_reservations": "A cada 1 min",
  "orders.sla_alerts": "A cada 5 min",
  "orders.pickup_hold": "A cada 15 min",
  "payments.expire_pix": "A cada 1 min",
  "payments.reconcile": "A cada 5 min",
  "payments.process_event": "Sob demanda (webhook)",
  "payments.process_refund": "Sob demanda (reembolso)",
  "privacy.purge_cpf": "Diário (03:15)",
  "maintenance.cleanup": "Diário (03:30)",
  "maintenance.heartbeat": "A cada 1 min",
  "maintenance.rate_limit_cleanup": "A cada 1 h",
  "maintenance.job_cleanup": "Diário (03:00)",
};

function mergeScheduledJobs(byName: readonly JobNameStatDto[]): JobNameStatDto[] {
  const byNameMap = new Map<string, JobNameStatDto>(
    byName.map((row) => [row.name, row]),
  );

  for (const jobName of Object.keys(SCHEDULED_JOB_CADENCE)) {
    if (!byNameMap.has(jobName)) {
      byNameMap.set(jobName, {
        name: jobName,
        pending: 0,
        running: 0,
        done: 0,
        failed: 0,
        lastFinishedAt: null,
        lastStatus: null,
      });
    }
  }

  return Array.from(byNameMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

export default async function AdminSystemJobsPage() {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fsistema%2Fjobs");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const overviewRes = await getAdminJobsOverview(actor);
  if (isErr(overviewRes)) {
    redirect("/admin");
  }

  const unitState = await resolveActiveAdminUnit(actor);
  const stats = overviewRes.value;
  const rowsByName = mergeScheduledJobs(stats.byName);

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/sistema/jobs"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Fila de jobs do sistema
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Monitoramento da fila interna em PostgreSQL (ADR-012). Acesso
            exclusivo para administradores.
          </p>
        </div>

        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase text-ink-muted">
              Pendentes
            </p>
            <p className="mt-1 font-display text-2xl font-bold text-ink">
              {stats.pending}
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {stats.oldestPendingAgeSeconds !== null
                ? `Mais antigo atrasado há ${stats.oldestPendingAgeSeconds}s`
                : "Nenhum atrasado"}
            </p>
          </div>
          <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase text-ink-muted">
              Em execução
            </p>
            <p className="mt-1 font-display text-2xl font-bold text-ink">
              {stats.running}
            </p>
          </div>
          <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase text-ink-muted">
              Concluídos (7 dias)
            </p>
            <p className="mt-1 font-display text-2xl font-bold text-ink">
              {stats.done}
            </p>
          </div>
          <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase text-ink-muted">
              Falhos (30 dias)
            </p>
            <p className="mt-1 font-display text-2xl font-bold text-ink">
              {stats.failed}
            </p>
          </div>
        </section>

        <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-4">
          <h2 className="font-display text-base font-bold text-ink">
            Status por tipo de job
          </h2>
          {rowsByName.length === 0 ? (
            <p className="text-sm text-ink-muted">
              Nenhum job registrado até o momento.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-brand-200 text-xs uppercase text-ink-muted">
                  <tr>
                    <th className="py-2 pr-4">Job</th>
                    <th className="py-2 pr-4">Agenda</th>
                    <th className="py-2 pr-4">Pendentes</th>
                    <th className="py-2 pr-4">Rodando</th>
                    <th className="py-2 pr-4">Concluídos</th>
                    <th className="py-2 pr-4">Falhos</th>
                    <th className="py-2">Última execução</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-brand-100">
                  {rowsByName.map((row) => (
                    <tr key={row.name}>
                      <td className="py-2 pr-4 font-mono text-xs text-ink">
                        {row.name}
                      </td>
                      <td className="py-2 pr-4 text-xs text-ink-muted">
                        {SCHEDULED_JOB_CADENCE[row.name] ?? "Sob demanda"}
                      </td>
                      <td className="py-2 pr-4">{row.pending}</td>
                      <td className="py-2 pr-4">{row.running}</td>
                      <td className="py-2 pr-4">{row.done}</td>
                      <td className="py-2 pr-4">
                        {row.failed > 0 ? (
                          <Badge tone="danger">{row.failed}</Badge>
                        ) : (
                          0
                        )}
                      </td>
                      <td className="py-2 text-xs text-ink-muted">
                        {row.lastFinishedAt ? (
                          <span className="inline-flex items-center gap-2">
                            <span>
                              {formatDateTimeBr(new Date(row.lastFinishedAt))}
                            </span>
                            {row.lastStatus === "failed" ? (
                              <Badge tone="danger">falhou</Badge>
                            ) : (
                              <Badge tone="brand">ok</Badge>
                            )}
                          </span>
                        ) : (
                          "Nunca executado"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-brand-200 bg-white p-6 shadow-sm space-y-4">
          <h2 className="font-display text-base font-bold text-ink">
            Falhas recentes
          </h2>
          {stats.recentFailed.length === 0 ? (
            <p className="text-sm text-ink-muted">
              Nenhuma falha permanente registrada.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-brand-200 text-xs uppercase text-ink-muted">
                  <tr>
                    <th className="py-2 pr-4">Job</th>
                    <th className="py-2 pr-4">Tentativas</th>
                    <th className="py-2 pr-4">Código de erro</th>
                    <th className="py-2">Finalizado em</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-brand-100">
                  {stats.recentFailed.map((f) => (
                    <tr key={f.id}>
                      <td className="py-2 pr-4 font-mono text-xs text-ink">
                        {f.name}
                      </td>
                      <td className="py-2 pr-4">
                        {f.attempts}/{f.maxAttempts}
                      </td>
                      <td className="py-2 pr-4 font-mono text-xs text-red-700">
                        {f.lastErrorCode ?? "JOB_ERROR"}
                      </td>
                      <td className="py-2 text-xs text-ink-muted">
                        {f.finishedAt
                          ? formatDateTimeBr(new Date(f.finishedAt))
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </AdminShell>
  );
}
