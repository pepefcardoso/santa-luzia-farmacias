import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { listAdminPrivacyRequests } from "@/modules/privacy/queries";
import { AdminShell } from "../AdminShell";
import { AdminPrivacyQueueClient } from "./AdminPrivacyQueueClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Privacidade (LGPD) — Admin | Santa Luzia",
};

const TABS = [
  { key: "open", label: "Abertas" },
  { key: "pending_verification", label: "Aguardando verificação" },
  { key: "done", label: "Concluídas" },
  { key: "rejected", label: "Rejeitadas" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

function parseTab(raw?: string): TabKey {
  if (
    raw === "pending_verification" ||
    raw === "done" ||
    raw === "rejected" ||
    raw === "open"
  ) {
    return raw;
  }
  return "open";
}

export default async function AdminPrivacidadePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fprivacidade");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const params = await searchParams;
  const activeTab = parseTab(params.status);
  const unitState = await resolveActiveAdminUnit(actor);

  const listResult = await listAdminPrivacyRequests(actor, {
    status: activeTab,
  });

  if (isErr(listResult)) {
    redirect("/admin");
  }

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/privacidade"
    >
      <div className="space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">
            Solicitações de Privacidade (LGPD)
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Atendimento a pedidos de exportação e exclusão/anonimização de dados
            pessoais (acesso exclusivo de administradores).
          </p>
        </div>

        <nav
          aria-label="Filtrar solicitações por status"
          className="flex flex-wrap gap-2"
        >
          {TABS.map((tab) => {
            const active = tab.key === activeTab;
            return (
              <Link
                key={tab.key}
                href={`/admin/privacidade?status=${tab.key}`}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-11 items-center rounded-lg border px-4 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "border-brand-700 bg-brand-700 text-white"
                    : "border-brand-200 bg-white text-ink hover:bg-brand-50"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>

        <AdminPrivacyQueueClient items={listResult.value} />
      </div>
    </AdminShell>
  );
}
