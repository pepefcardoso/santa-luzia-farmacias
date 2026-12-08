import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Badge } from "@/app/_ui";
import { cents, formatBrl } from "@/lib/money";
import { isErr } from "@/lib/result";
import { formatDateTimeBr } from "@/lib/time";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { getAdminCustomerDetail } from "@/modules/orders/queries";
import { AdminShell } from "../../AdminShell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Detalhes do cliente — Admin | Santa Luzia",
};

export default async function AdminClienteDetalhePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect(`/admin/login?next=${encodeURIComponent(`/admin/clientes/${id}`)}`);
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const unitState = await resolveActiveAdminUnit(actor);
  const detailResult = await getAdminCustomerDetail(actor, id);

  if (isErr(detailResult)) {
    if (detailResult.error.code === "FORBIDDEN") {
      redirect("/admin");
    }
    notFound();
  }

  const customer = detailResult.value;

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/clientes"
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link
              href="/admin/clientes"
              className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 hover:underline"
            >
              ← Voltar para clientes
            </Link>
            <h1 className="font-display text-2xl font-bold text-ink">
              {customer.contactName}
            </h1>
          </div>
          <Badge tone={customer.customerId ? "brand" : "neutral"}>
            {customer.customerId ? "Conta vinculada" : "Pedido como convidado"}
          </Badge>
        </div>

        <section
          aria-label="Dados de contato"
          className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm"
        >
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-muted">
                E-mail
              </dt>
              <dd className="mt-0.5 break-all font-medium text-ink">
                {customer.contactEmail}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-muted">
                Telefone
              </dt>
              <dd className="mt-0.5 font-medium text-ink">
                {customer.contactPhone || "Não informado"}
              </dd>
            </div>
          </dl>
        </section>

        <section aria-label="Pedidos do cliente" className="space-y-3">
          <h2 className="font-display text-lg font-semibold text-ink">
            Pedidos nas unidades autorizadas ({customer.orders.length})
          </h2>

          {customer.orders.length === 0 ? (
            <div className="rounded-xl border border-brand-200 bg-white p-6 text-sm text-ink-muted">
              Nenhum pedido encontrado nas unidades autorizadas.
            </div>
          ) : (
            <ul className="space-y-3">
              {customer.orders.map((ord) => (
                <li
                  key={ord.id}
                  className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-ink">
                        {ord.number}
                      </span>
                      <Badge tone="neutral">{ord.status}</Badge>
                      <Badge tone="brand">{ord.unitShortName}</Badge>
                    </div>
                    <p className="text-xs text-ink-muted">
                      {formatDateTimeBr(new Date(ord.createdAt))} · Total:{" "}
                      <strong className="text-ink">
                        {formatBrl(cents(ord.totalCents))}
                      </strong>
                    </p>
                  </div>

                  <Link
                    href={`/admin/pedidos/${encodeURIComponent(ord.number)}`}
                    className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-brand-300 bg-brand-50 px-4 py-2 text-sm font-medium text-brand-800 hover:bg-brand-100"
                  >
                    Abrir pedido
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AdminShell>
  );
}
