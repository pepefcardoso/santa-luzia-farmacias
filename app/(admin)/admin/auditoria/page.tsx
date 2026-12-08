import { redirect } from "next/navigation";
import {
  Badge,
  Button,
  FormField,
  Input,
  Pagination,
  Select,
  Table,
  Toast,
} from "@/app/_ui";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import { listAuditLogs } from "@/modules/audit/queries";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { AdminShell } from "../AdminShell";

export const dynamic = "force-dynamic";

interface AuditSearchParams {
  action?: string;
  entityType?: string;
  actorId?: string;
  unitId?: string;
  cursor?: string;
}

export default async function AdminAuditoriaPage({
  searchParams,
}: {
  searchParams: Promise<AuditSearchParams>;
}) {
  const state = await getStaffSessionState();

  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fauditoria");
  }

  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const params = await searchParams;
  const unitState = await resolveActiveAdminUnit(actor);

  const effectiveUnitId =
    params.unitId && params.unitId !== "all"
      ? params.unitId
      : (unitState.activeUnitId ?? undefined);

  const auditResult = await listAuditLogs(actor, {
    action: params.action || undefined,
    entityType: params.entityType || undefined,
    actorId: params.actorId || undefined,
    unitId: effectiveUnitId,
    cursor: params.cursor || undefined,
    limit: 25,
  });

  if (isErr(auditResult) && auditResult.error.code === "FORBIDDEN") {
    redirect("/admin");
  }

  const unitMap = new Map(unitState.units.map((u) => [u.id, u.shortName]));

  let nextHref: string | null = null;
  if (!isErr(auditResult) && auditResult.value.nextCursor) {
    const qs = new URLSearchParams();
    if (params.action) qs.set("action", params.action);
    if (params.entityType) qs.set("entityType", params.entityType);
    if (params.actorId) qs.set("actorId", params.actorId);
    if (params.unitId) qs.set("unitId", params.unitId);
    qs.set("cursor", auditResult.value.nextCursor);
    nextHref = `/admin/auditoria?${qs.toString()}`;
  }

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/auditoria"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Auditoria
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Trilha imutável de eventos de segurança e operação (sem dados
            pessoais).
          </p>
        </div>

        <form
          method="get"
          action="/admin/auditoria"
          className="grid gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm sm:grid-cols-4"
        >
          <FormField id="audit-action" label="Ação">
            <Input
              id="audit-action"
              name="action"
              defaultValue={params.action ?? ""}
              placeholder="ex.: staff.login"
            />
          </FormField>

          <FormField id="audit-entity" label="Entidade">
            <Input
              id="audit-entity"
              name="entityType"
              defaultValue={params.entityType ?? ""}
              placeholder="ex.: staff_user"
            />
          </FormField>

          <FormField id="audit-actor" label="ID do ator">
            <Input
              id="audit-actor"
              name="actorId"
              defaultValue={params.actorId ?? ""}
              placeholder="ID interno"
            />
          </FormField>

          <FormField id="audit-unit" label="Unidade">
            <Select
              id="audit-unit"
              name="unitId"
              defaultValue={params.unitId ?? unitState.activeUnitId ?? "all"}
            >
              {unitState.canViewAllUnits ? (
                <option value="all">Todas</option>
              ) : null}
              {unitState.units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.shortName}
                </option>
              ))}
            </Select>
          </FormField>

          <div className="flex items-end gap-2 sm:col-span-4">
            <Button type="submit">Filtrar</Button>
          </div>
        </form>

        {isErr(auditResult) ? (
          <Toast tone="danger" message={auditResult.error.message} />
        ) : auditResult.value.items.length === 0 ? (
          <p className="rounded-xl border border-brand-200 bg-white p-4 text-sm text-ink-muted">
            Nenhum evento encontrado para os filtros selecionados.
          </p>
        ) : (
          <>
            <Table
              caption="Registros de auditoria"
              headers={[
                "Data/Hora",
                "Ação",
                "Entidade",
                "Ator",
                "Unidade",
                "Detalhes",
              ]}
            >
              {auditResult.value.items.map((item) => (
                <tr key={item.id}>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-ink-muted">
                    {formatDateTimeBr(new Date(item.createdAt))}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone="neutral">{item.action}</Badge>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {item.entityType}
                    {item.entityId ? (
                      <span className="block font-mono text-[11px] text-ink-muted">
                        {item.entityId}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-muted">
                    {item.actorRole ?? "—"}
                    {item.actorId ? (
                      <span className="block font-mono text-[11px]">
                        {item.actorId}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-muted">
                    {item.unitId ? (unitMap.get(item.unitId) ?? item.unitId) : "Global"}
                  </td>
                  <td className="max-w-xs px-4 py-3">
                    <pre
                      tabIndex={0}
                      className="overflow-x-auto rounded bg-surface p-2 font-mono text-[11px] text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
                    >
                      {JSON.stringify(item.payload)}
                    </pre>
                  </td>
                </tr>
              ))}
            </Table>

            <Pagination
              hasMore={Boolean(auditResult.value.nextCursor)}
              nextHref={nextHref}
              summary={`Exibindo ${auditResult.value.items.length} registro(s)`}
            />
          </>
        )}
      </div>
    </AdminShell>
  );
}
