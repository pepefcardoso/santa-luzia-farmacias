import type { Action } from "@/modules/identity/queries";

export interface AdminNavItem {
  id: string;
  label: string;
  href: string;
  requiredAction?: Action;
  implemented: boolean;
}

const ALL_ADMIN_NAV_ITEMS: readonly AdminNavItem[] = [
  { id: "home", label: "Início", href: "/admin", implemented: true },
  {
    id: "orders",
    label: "Pedidos",
    href: "/admin/pedidos",
    requiredAction: "order.view_unit",
    implemented: true,
  },
  {
    id: "deliveries",
    label: "Entregas",
    href: "/admin/entregas",
    requiredAction: "order.view_unit",
    implemented: true,
  },
  {
    id: "payment-pendencies",
    label: "Pendências",
    href: "/admin/pagamentos/pendencias",
    requiredAction: "payment.refund",
    implemented: true,
  },
  {
    id: "stock",
    label: "Estoque",
    href: "/admin/estoque/revisao",
    requiredAction: "stock.view",
    implemented: true,
  },
  {
    id: "catalog",
    label: "Catálogo",
    href: "/admin/produtos",
    requiredAction: "product.edit",
    implemented: true,
  },
  {
    id: "customers",
    label: "Clientes",
    href: "/admin/clientes",
    requiredAction: "customer.list_view",
    implemented: true,
  },
  {
    id: "privacy",
    label: "Privacidade",
    href: "/admin/privacidade",
    requiredAction: "privacy.request_process",
    implemented: true,
  },
  {
    id: "settings",
    label: "Configurações",
    href: "/admin/configuracoes",
    requiredAction: "settings.units_manage",
    implemented: true,
  },
  {
    id: "team",
    label: "Equipe",
    href: "/admin/equipe",
    requiredAction: "staff.manage",
    implemented: true,
  },
  {
    id: "audit",
    label: "Auditoria",
    href: "/admin/auditoria",
    requiredAction: "audit.view",
    implemented: true,
  },
  {
    id: "jobs",
    label: "Jobs",
    href: "/admin/sistema/jobs",
    requiredAction: "staff.manage",
    implemented: true,
  },
  { id: "account", label: "Conta", href: "/admin/conta", implemented: true },
];

/**
 * Computes visible admin navigation items strictly from `getCapabilities(actor)` (F1-07 AC-1).
 * Visibility only — authorization is always enforced server-side in queries/commands.
 */
export function getAdminNavItems(
  capabilities: readonly Action[],
): AdminNavItem[] {
  const capSet = new Set<Action>(capabilities);
  return ALL_ADMIN_NAV_ITEMS.filter(
    (item) => !item.requiredAction || capSet.has(item.requiredAction),
  );
}
