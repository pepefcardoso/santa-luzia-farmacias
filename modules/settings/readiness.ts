import "server-only";
import { isValidCnpj } from "@/lib/cnpj";
import type { DbExecutor } from "@/lib/db/types";
import { getEnv } from "@/lib/env";
import {
  isLegalDocumentIndexable,
  LEGAL_DOCUMENT_KEYS,
  LEGAL_DOCUMENTS,
  type LegalDocumentKey,
  type LegalDocumentMeta,
} from "@/lib/legal-documents";
import type {
  CheckoutReadinessProbes,
  ReadinessCheckItem,
  StoreReadinessProbes,
  StoreReadinessReport,
  UnitCheckoutReadinessReport,
} from "./dto";
import {
  getPublicStoreLegalInfo,
  getSetting,
  hasCompleteUnitProfileAndHours,
  isUnitProfileAndHoursComplete,
  listUnitProfiles,
} from "./queries";

export interface EvaluateReadinessOptions {
  db?: DbExecutor;
  probes?: Partial<StoreReadinessProbes>;
  legalDocuments?: Record<LegalDocumentKey, LegalDocumentMeta>;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Evaluates all store readiness checks required before enabling `store.enabled` (F2-08).
 *
 * Returns `ready: true` only when all 7 blocking checks pass.
 * Non-blocking warnings (CSP mode, backup confirmation) are reported separately.
 */
export async function evaluateStoreReadiness(
  options?: EvaluateReadinessOptions,
): Promise<StoreReadinessReport> {
  const docs = options?.legalDocuments ?? LEGAL_DOCUMENTS;
  const legal = await getPublicStoreLegalInfo({ db: options?.db, fresh: true });
  const unitComplete = await hasCompleteUnitProfileAndHours({
    db: options?.db,
  });

  const probes = options?.probes;

  // 1. Dados legais completos + CNPJ válido + e-mail do encarregado
  const missingLegalFields: string[] = [];
  if (!legal.legalName?.trim()) missingLegalFields.push("razão social");
  if (!legal.cnpj?.trim()) {
    missingLegalFields.push("CNPJ");
  } else if (!isValidCnpj(legal.cnpj)) {
    missingLegalFields.push("CNPJ válido");
  }
  if (!legal.afe?.trim()) missingLegalFields.push("AFE");
  if (!legal.sanitaryLicense?.trim()) missingLegalFields.push("alvará sanitário");
  if (!legal.rtName?.trim()) missingLegalFields.push("nome do(a) RT");
  if (!legal.rtCrf?.trim()) missingLegalFields.push("CRF do(a) RT");
  if (!legal.dpoEmail?.trim() || !SIMPLE_EMAIL_RE.test(legal.dpoEmail.trim())) {
    missingLegalFields.push("e-mail do encarregado (DPO)");
  }

  const legalDataOk = missingLegalFields.length === 0;

  // 2. Versões dos textos legais = CONTENT_VERSION e STATUS === "approved"
  const versionIssues: string[] = [];
  const configuredVersions: Record<LegalDocumentKey, string> = {
    terms: legal.termsVersion,
    privacy: legal.privacyVersion,
    returns: legal.returnsVersion,
  };

  for (const key of LEGAL_DOCUMENT_KEYS) {
    const doc = docs[key];
    const configured = configuredVersions[key];
    if (!isLegalDocumentIndexable(doc)) {
      versionIssues.push(`${doc.label} ainda em rascunho`);
    } else if (configured !== doc.version) {
      versionIssues.push(
        `${doc.label}: configuração (${configured}) difere do texto publicado (${doc.version})`,
      );
    }
  }
  const legalVersionsOk = versionIssues.length === 0;

  // 3-7. Cross-module probes (optional when called directly without composition;
  // if a probe is omitted, treat as failed so direct `setSetting` cannot silently bypass).
  const [hasCategory, hasProductImg, hasAdmin2fa] = await Promise.all([
    probes?.hasSellableCategory ? probes.hasSellableCategory() : Promise.resolve(false),
    probes?.hasPublishedProductWithImage
      ? probes.hasPublishedProductWithImage()
      : Promise.resolve(false),
    probes?.hasActiveAdminWith2fa
      ? probes.hasActiveAdminWith2fa()
      : Promise.resolve(false),
  ]);

  const mailConfigured = probes?.isMailConfigured
    ? probes.isMailConfigured()
    : false;

  const blockers: ReadinessCheckItem[] = [
    {
      id: "legal_data",
      label: "Dados legais completos, CNPJ válido e e-mail do DPO",
      ok: legalDataOk,
      severity: "blocker",
      detail: legalDataOk
        ? "Razão social, CNPJ, RT/CRF, AFE, licença sanitária e e-mail do encarregado preenchidos."
        : `Faltando ou inválido: ${missingLegalFields.join(", ")}.`,
      fixHref: "/admin/configuracoes?aba=legal",
      fixLabel: "Preencher dados legais",
    },
    {
      id: "legal_versions",
      label: "Textos legais aprovados e versões sincronizadas",
      ok: legalVersionsOk,
      severity: "blocker",
      detail: legalVersionsOk
        ? "Termos, Privacidade e Trocas aprovados e sincronizados com a configuração."
        : versionIssues.join("; "),
      fixHref: "/admin/configuracoes?aba=legal",
      fixLabel: "Revisar versões legais",
    },
    {
      id: "unit_profile",
      label: "Pelo menos 1 unidade com perfil, contato e horários completos",
      ok: unitComplete,
      severity: "blocker",
      detail: unitComplete
        ? "Unidade ativa com endereço, telefone/WhatsApp e horários cadastrados."
        : "Complete endereço, telefone/WhatsApp e horários de pelo menos uma unidade ativa.",
      fixHref: "/admin/configuracoes?aba=unidades",
      fixLabel: "Configurar unidades",
    },
    {
      id: "sellable_category",
      label: "Pelo menos 1 categoria vendável ativa",
      ok: hasCategory,
      severity: "blocker",
      detail: hasCategory
        ? "Categoria vendável ativa encontrada."
        : "Cadastre ou habilite pelo menos uma categoria vendável (perfumaria/cosméticos/higiene/fraldas).",
      fixHref: "/admin/categorias",
      fixLabel: "Gerenciar categorias",
    },
    {
      id: "published_product_with_image",
      label: "Pelo menos 1 produto publicado com imagem",
      ok: hasProductImg,
      severity: "blocker",
      detail: hasProductImg
        ? "Produto publicado com imagem encontrado."
        : "Publique pelo menos um produto com imagem cadastrada.",
      fixHref: "/admin/produtos",
      fixLabel: "Gerenciar produtos",
    },
    {
      id: "smtp_configured",
      label: "SMTP configurado por variável de ambiente",
      ok: mailConfigured,
      severity: "blocker",
      detail: mailConfigured
        ? "Transporte SMTP com host e remetente configurados."
        : "Configure MAIL_TRANSPORT=smtp, SMTP_HOST e MAIL_FROM no ambiente.",
      fixHref: "/admin/configuracoes?aba=notificacoes",
      fixLabel: "Ver notificações",
    },
    {
      id: "admin_2fa",
      label: "Pelo menos 1 administrador ativo com 2FA",
      ok: hasAdmin2fa,
      severity: "blocker",
      detail: hasAdmin2fa
        ? "Administrador ativo com autenticação em dois fatores habilitada."
        : "Ative o 2FA (TOTP) em pelo menos uma conta de administrador ativa.",
      fixHref: "/admin/equipe",
      fixLabel: "Gerenciar equipe",
    },
  ];

  // Non-blocking warnings
  const cspMode = probes?.cspMode ? probes.cspMode() : getEnv().CSP_MODE;
  const hasRecentBackup = probes?.hasRecentBackup
    ? await probes.hasRecentBackup()
    : false;

  const warnings: ReadinessCheckItem[] = [
    {
      id: "csp_enforce",
      label: "CSP em modo enforce",
      ok: cspMode === "enforce",
      severity: "warning",
      detail:
        cspMode === "enforce"
          ? "CSP_MODE=enforce ativo."
          : `CSP_MODE atual é "${cspMode}". Recomenda-se "enforce" em produção.`,
      fixHref: "/admin/configuracoes?aba=prontidao",
      fixLabel: "Verificar ambiente",
    },
    {
      id: "recent_backup",
      label: "Backup recente confirmado",
      ok: hasRecentBackup,
      severity: "warning",
      detail: hasRecentBackup
        ? "Backup recente registrado."
        : "Nenhum backup recente registrado automaticamente. Confirme o backup na VPS antes de abrir a loja.",
      fixHref: "/admin/configuracoes?aba=prontidao",
      fixLabel: "Checklist operacional",
    },
  ];

  // WS3: Post-V1 feature flags status (informational — off by design in V1)
  // FX4: Also read payment.payAtStoreEnabled to ensure at least 1 payment method is enabled.
  const [payAtStoreEnabled, pixEnabled, cardEnabled, unitProfiles] =
    await Promise.all([
      getSetting("payment.payAtStoreEnabled", { db: options?.db, fresh: true }),
      getSetting("payments.pix.enabled", { db: options?.db, fresh: true }),
      getSetting("payments.card.enabled", { db: options?.db, fresh: true }),
      listUnitProfiles({ db: options?.db }),
    ]);
  const anyPaymentMethodEnabled =
    payAtStoreEnabled || pixEnabled || cardEnabled;

  blockers.push({
    id: "payment_method_enabled",
    label: "Pelo menos 1 forma de pagamento habilitada",
    ok: anyPaymentMethodEnabled,
    severity: "blocker",
    detail: anyPaymentMethodEnabled
      ? "Pelo menos uma forma de pagamento (retirada na loja, Pix ou cartão) está ativa."
      : "Todas as formas de pagamento estão desativadas. Habilite pagamento na retirada, Pix ou cartão.",
    fixHref: "/admin/configuracoes?aba=pagamentos",
    fixLabel: "Configurar pagamentos",
  });
  const unitDeliveryStates = await Promise.all(
    unitProfiles.map((u) =>
      getSetting("delivery.enabled", {
        unitId: u.unitId,
        db: options?.db,
        fresh: true,
      }),
    ),
  );
  const anyDeliveryEnabled = unitDeliveryStates.some(Boolean);

  const featureFlags: ReadinessCheckItem[] = [
    {
      id: "flag_payments_pix",
      label: "Pix online (payments.pix.enabled)",
      ok: true,
      severity: "info",
      detail: pixEnabled
        ? "Habilitado (release pós-V1)."
        : "Desligado por design (V1 = retirada com pagamento na loja).",
      fixHref: "/admin/configuracoes?aba=pagamentos",
      fixLabel: "Ver pagamentos",
    },
    {
      id: "flag_payments_card",
      label: "Cartão online (payments.card.enabled)",
      ok: true,
      severity: "info",
      detail: cardEnabled
        ? "Habilitado (release pós-V1)."
        : "Desligado por design (V1 = retirada com pagamento na loja).",
      fixHref: "/admin/configuracoes?aba=pagamentos",
      fixLabel: "Ver pagamentos",
    },
    {
      id: "flag_delivery",
      label: "Entrega local (delivery.enabled)",
      ok: true,
      severity: "info",
      detail: anyDeliveryEnabled
        ? "Habilitado em ao menos uma unidade (release pós-V1)."
        : "Desligado por design (V1 = retirada em loja).",
      fixHref: "/admin/configuracoes?aba=entrega",
      fixLabel: "Ver entrega",
    },
  ];

  const failedBlockers = blockers.filter((b) => !b.ok);

  return {
    ready: failedBlockers.length === 0,
    blockers,
    warnings,
    featureFlags,
    missingLabels: failedBlockers.map((b) => `${b.label} (${b.detail})`),
  };
}

export interface EvaluateCheckoutReadinessOptions {
  db?: DbExecutor;
  probes?: Partial<CheckoutReadinessProbes>;
}

/**
 * Evaluates unit-level readiness before enabling `checkout.enabled` (F3a-04):
 * 1. Unit has complete profile & business hours.
 * 2. Unit has at least one recorded stock review (`counted_at IS NOT NULL`).
 */
export async function evaluateUnitCheckoutReadiness(
  unitId: string,
  options?: EvaluateCheckoutReadinessOptions,
): Promise<UnitCheckoutReadinessReport> {
  const [profileAndHoursOk, stockReviewOk] = await Promise.all([
    isUnitProfileAndHoursComplete(unitId, { db: options?.db }),
    options?.probes?.hasUnitStockReview
      ? options.probes.hasUnitStockReview(unitId)
      : Promise.resolve(false),
  ]);

  const blockers: ReadinessCheckItem[] = [
    {
      id: "unit_profile_and_hours",
      label: "Perfil e horários da unidade completos",
      ok: profileAndHoursOk,
      severity: "blocker",
      detail: profileAndHoursOk
        ? "Endereço, contato e horários semanais preenchidos."
        : "Complete endereço, telefone/WhatsApp e horários desta unidade antes de ativar o checkout.",
      fixHref: "/admin/configuracoes",
      fixLabel: "Configurar unidade",
    },
    {
      id: "unit_stock_review",
      label: "Ao menos 1 revisão de estoque registrada na unidade",
      ok: stockReviewOk,
      severity: "blocker",
      detail: stockReviewOk
        ? "Contagem de estoque registrada na unidade."
        : "Faça e salve ao menos uma conferência na Revisão de estoque desta unidade.",
      fixHref: "/admin/estoque/revisao",
      fixLabel: "Abrir revisão de estoque",
    },
  ];

  const failedBlockers = blockers.filter((b) => !b.ok);

  return {
    unitId,
    ready: failedBlockers.length === 0,
    blockers,
    missingLabels: failedBlockers.map((b) => `${b.label} (${b.detail})`),
  };
}
