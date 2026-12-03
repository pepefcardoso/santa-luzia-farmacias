export type PermissionLevel = "allow" | "unit" | "own" | "deny";

export const PERMISSION_COLUMNS = [
  "anon",
  "customer",
  "attendant",
  "pharmacist",
  "manager",
  "admin",
] as const;

export type PermissionColumn = (typeof PERMISSION_COLUMNS)[number];

export const ACTIONS = [
  "catalog.view_public",
  "order.create",
  "order.access_via_link",
  "customer.account_manage",
  "customer.orders_view",
  "privacy.request_submit",
  "privacy.request_process",
  "product.edit",
  "product.edit_price",
  "product.publish",
  "product.publish_review_required",
  "product.approve_quarantine",
  "catalog.import_csv",
  "catalog.manage_taxonomy",
  "category.configure_sellable",
  "stock.view",
  "stock.edit",
  "order.view_unit",
  "order.confirm_or_adjust",
  "order.update_fulfillment",
  "order.record_store_payment",
  "order.record_trier",
  "order.resend_payment_link",
  "order.reopen_expired",
  "order.cancel_paid",
  "payment.refund",
  "customer.list_view",
  "settings.legal_manage",
  "settings.units_manage",
  "settings.store_enabled",
  "settings.checkout_enabled",
  "settings.unit_kill_switch",
  "settings.order_policy_manage",
  "settings.confirmation_mode_manage",
  "settings.payment_manage",
  "settings.delivery_manage",
  "settings.notification_manage",
  "staff.manage",
  "integration.api_keys_manage",
  "audit.view",
  "reports.view",
] as const;

export type Action = (typeof ACTIONS)[number];

export const ROW_LABEL_TO_ACTION: Readonly<
  Record<string, Action | readonly Action[]>
> = {
  "Ver catálogo público": "catalog.view_public",
  "Criar pedido (checkout, inclui convidado)": "order.create",
  "Ver/pagar pedido via link de acesso (token do pedido)":
    "order.access_via_link",
  "Conta/endereços próprios": "customer.account_manage",
  "Ver próprios pedidos": "customer.orders_view",
  "Solicitar exportação/exclusão (LGPD)": "privacy.request_submit",
  "Processar solicitação LGPD": "privacy.request_process",
  "Criar/editar produto (nome, descrição, categoria, imagem)": "product.edit",
  "Editar preço/promoção": "product.edit_price",
  "Publicar/despublicar produto": "product.publish",
  "Publicar produto de categoria com revisão obrigatória":
    "product.publish_review_required",
  "Aprovar item em quarentena": "product.approve_quarantine",
  "Importar CSV": "catalog.import_csv",
  "Categorias/marcas": "catalog.manage_taxonomy",
  "Marcar categoria como vendável / exigir revisão":
    "category.configure_sellable",
  "Ver estoque e movimentos": "stock.view",
  "Editar estoque (produto e revisão)": "stock.edit",
  "Ver pedidos da unidade": "order.view_unit",
  "Confirmar / ajustar (só reduz) / recusar": "order.confirm_or_adjust",
  "Alterar status de fulfillment": "order.update_fulfillment",
  "Registrar recebimento na loja (pedido pago na retirada)":
    "order.record_store_payment",
  "Registrar dados do Trier (venda, NF)": "order.record_trier",
  "Reenviar link de pagamento": "order.resend_payment_link",
  "Reabrir pedido expirado": "order.reopen_expired",
  "Cancelar pedido pago": "order.cancel_paid",
  "Reembolso total/parcial": "payment.refund",
  "Ver lista de clientes/contatos": "customer.list_view",
  "Dados legais da loja / textos de privacidade": "settings.legal_manage",
  "Unidades, horários, feriados": "settings.units_manage",
  "Flags (`store.enabled`, `checkout.enabled`)": [
    "settings.store_enabled",
    "settings.checkout_enabled",
  ],
  'Kill switch "unidade fechada temporariamente"': "settings.unit_kill_switch",
  "Política de pedidos (SLA, TTLs, mínimo)": "settings.order_policy_manage",
  "`orders.confirmationMode`": "settings.confirmation_mode_manage",
  "Configurações de pagamento": "settings.payment_manage",
  "Configurações de entrega (faixas, slots)": "settings.delivery_manage",
  "Configurações de notificação": "settings.notification_manage",
  "Gerenciar equipe (convites, papéis, unidades)": "staff.manage",
  "Chaves da API de integração": "integration.api_keys_manage",
  "Ver auditoria": "audit.view",
  Relatórios: "reports.view",
};

type MatrixRow = Readonly<Record<PermissionColumn, PermissionLevel>>;

const row = (
  anon: PermissionLevel,
  customer: PermissionLevel,
  attendant: PermissionLevel,
  pharmacist: PermissionLevel,
  manager: PermissionLevel,
  admin: PermissionLevel,
): MatrixRow => ({
  anon,
  customer,
  attendant,
  pharmacist,
  manager,
  admin,
});

export const MATRIX: Readonly<Record<Action, MatrixRow>> = {
  "catalog.view_public": row("allow", "allow", "allow", "allow", "allow", "allow"),
  "order.create": row("allow", "allow", "deny", "deny", "deny", "deny"),
  "order.access_via_link": row("allow", "allow", "deny", "deny", "deny", "deny"),
  "customer.account_manage": row("deny", "own", "deny", "deny", "deny", "deny"),
  "customer.orders_view": row("deny", "own", "deny", "deny", "deny", "deny"),
  "privacy.request_submit": row("deny", "own", "deny", "deny", "deny", "deny"),
  "privacy.request_process": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "product.edit": row("deny", "deny", "deny", "allow", "allow", "allow"),
  "product.edit_price": row("deny", "deny", "deny", "deny", "allow", "allow"),
  "product.publish": row("deny", "deny", "deny", "allow", "allow", "allow"),
  "product.publish_review_required": row("deny", "deny", "deny", "allow", "deny", "allow"),
  "product.approve_quarantine": row("deny", "deny", "deny", "allow", "deny", "allow"),
  "catalog.import_csv": row("deny", "deny", "deny", "deny", "allow", "allow"),
  "catalog.manage_taxonomy": row("deny", "deny", "deny", "deny", "allow", "allow"),
  "category.configure_sellable": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "stock.view": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "stock.edit": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "order.view_unit": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "order.confirm_or_adjust": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "order.update_fulfillment": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "order.record_store_payment": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "order.record_trier": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "order.resend_payment_link": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "order.reopen_expired": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "order.cancel_paid": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "payment.refund": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "customer.list_view": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "settings.legal_manage": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "settings.units_manage": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "settings.store_enabled": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "settings.checkout_enabled": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "settings.unit_kill_switch": row("deny", "deny", "unit", "unit", "unit", "allow"),
  "settings.order_policy_manage": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "settings.confirmation_mode_manage": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "settings.payment_manage": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "settings.delivery_manage": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "settings.notification_manage": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "staff.manage": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "integration.api_keys_manage": row("deny", "deny", "deny", "deny", "deny", "allow"),
  "audit.view": row("deny", "deny", "deny", "deny", "unit", "allow"),
  "reports.view": row("deny", "deny", "deny", "deny", "unit", "allow"),
};

/**
 * Actions that automatically record an `audit_log` entry (with `unit_id` when applicable)
 * when executed through `withStaffAction` (F1-05 AC-6).
 */
export const SENSITIVE_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "privacy.request_process",
  "product.approve_quarantine",
  "category.configure_sellable",
  "stock.edit",
  "order.cancel_paid",
  "payment.refund",
  "settings.legal_manage",
  "settings.store_enabled",
  "settings.checkout_enabled",
  "settings.unit_kill_switch",
  "settings.confirmation_mode_manage",
  "settings.payment_manage",
  "staff.manage",
  "integration.api_keys_manage",
]);

export interface ParsedCell {
  level: PermissionLevel;
  qualifier?: string;
}

function parseMarkdownCell(cell: string): ParsedCell {
  const trimmed = cell.trim();
  if (trimmed === "✓") return { level: "allow" };
  if (trimmed === "O") return { level: "own" };
  if (trimmed === "—" || trimmed === "-") return { level: "deny" };
  if (trimmed === "U") return { level: "unit" };
  const qualifiedUnit = trimmed.match(/^U\s*\(([^)]+)\)$/);
  if (qualifiedUnit?.[1]) {
    return { level: "unit", qualifier: qualifiedUnit[1].trim() };
  }
  throw new Error(`Unknown permission cell value: "${trimmed}"`);
}

export interface ParsedPermissionRow {
  label: string;
  cells: Record<PermissionColumn, ParsedCell>;
}

/**
 * Parses `docs/security/permissions.md` table rows for cell-by-cell parity testing (F1-05 AC-1).
 */
export function parsePermissionsMarkdown(
  markdown: string,
): ParsedPermissionRow[] {
  const rows: ParsedPermissionRow[] = [];
  const lines = markdown.split(/\r?\n/);
  let inTable = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) {
      if (inTable) break;
      continue;
    }

    const cells = trimmed
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim());

    if (cells.length !== 7) continue;

    // Skip header and separator rows
    if (cells[0] === "Ação" || cells[0]?.startsWith("---")) {
      inTable = true;
      continue;
    }

    inTable = true;
    rows.push({
      label: cells[0]!,
      cells: {
        anon: parseMarkdownCell(cells[1]!),
        customer: parseMarkdownCell(cells[2]!),
        attendant: parseMarkdownCell(cells[3]!),
        pharmacist: parseMarkdownCell(cells[4]!),
        manager: parseMarkdownCell(cells[5]!),
        admin: parseMarkdownCell(cells[6]!),
      },
    });
  }

  return rows;
}
