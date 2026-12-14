import { z } from "zod";
import type { Action } from "@/modules/identity/queries";

export type SettingScope = "global" | "unit";

export interface SettingDefinition<T = unknown> {
  readonly key: string;
  readonly schema: z.ZodType<T>;
  readonly defaultValue: T;
  readonly scope: SettingScope;
  /**
   * When scope is "unit" and no unit override exists, falls back to the "global" row
   * before falling back to `defaultValue`.
   */
  readonly fallbackToGlobal?: boolean;
  /** Minimum permission action required to mutate this key (from modules/identity/permissions.ts). */
  readonly action: Action;
  /** When true, audit_log records "[REDACTED]" instead of before/after values (F2-01 AC-6). */
  readonly sensitive: boolean;
  /**
   * When true, audit_log records only metadata `{ key, scope, versionBefore, versionAfter, changed: true }`
   * and NEVER before/after values (F2-01 AC-9, avoids PII in audit_log).
   */
  readonly pii: boolean;
  readonly description: string;
}

function defineSetting<T>(def: SettingDefinition<T>): SettingDefinition<T> {
  return def;
}

const nullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v.length === 0 ? null : v))
    .nullable();

const emailValueSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("E-mail inválido."));

const nullableEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => (v.length === 0 ? null : v))
  .nullable()
  .refine(
    (v) => v === null || emailValueSchema.safeParse(v).success,
    "E-mail inválido.",
  );

export const SETTINGS_REGISTRY = {
  "store.enabled": defineSetting({
    key: "store.enabled",
    schema: z.boolean(),
    defaultValue: false,
    scope: "global",
    action: "settings.store_enabled",
    sensitive: false,
    pii: false,
    description: "Liga ou desliga a loja online globalmente (kill switch global).",
  }),
  "store.indexingEnabled": defineSetting({
    key: "store.indexingEnabled",
    schema: z.boolean(),
    defaultValue: false,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description:
      "Permite indexação da vitrine (sitemap e meta robots) por buscadores. Mantenha desligado durante o piloto fechado; ligar apenas no lançamento público.",
  }),
  "store.noticeBanner": defineSetting({
    key: "store.noticeBanner",
    schema: nullableTrimmed(500),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Aviso exibido no topo da loja (ex.: feriado ou horário especial).",
  }),
  "store.legal.legalName": defineSetting({
    key: "store.legal.legalName",
    schema: nullableTrimmed(200),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Razão social exibida no rodapé legal e documentos.",
  }),
  "store.legal.cnpj": defineSetting({
    key: "store.legal.cnpj",
    schema: nullableTrimmed(18),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "CNPJ principal da empresa.",
  }),
  "store.legal.afe": defineSetting({
    key: "store.legal.afe",
    schema: nullableTrimmed(60),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Número da Autorização de Funcionamento de Empresa (AFE/Anvisa).",
  }),
  "store.legal.sanitaryLicense": defineSetting({
    key: "store.legal.sanitaryLicense",
    schema: nullableTrimmed(80),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Alvará sanitário vigente.",
  }),
  "store.legal.rtName": defineSetting({
    key: "store.legal.rtName",
    schema: nullableTrimmed(160),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Nome do(a) Farmacêutico(a) Responsável Técnico(a).",
  }),
  "store.legal.rtCrf": defineSetting({
    key: "store.legal.rtCrf",
    schema: nullableTrimmed(40),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "CRF do(a) Responsável Técnico(a).",
  }),
  "store.legal.dpoEmail": defineSetting({
    key: "store.legal.dpoEmail",
    schema: nullableEmailSchema,
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: true,
    description: "E-mail do encarregado de dados (DPO / LGPD).",
  }),
  "legal.termsVersion": defineSetting({
    key: "legal.termsVersion",
    schema: z.string().trim().min(1).max(40),
    defaultValue: "1.0",
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Versão vigente dos Termos de Uso.",
  }),
  "legal.privacyVersion": defineSetting({
    key: "legal.privacyVersion",
    schema: z.string().trim().min(1).max(40),
    defaultValue: "1.0",
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Versão vigente da Política de Privacidade.",
  }),
  "legal.returnsVersion": defineSetting({
    key: "legal.returnsVersion",
    schema: z.string().trim().min(1).max(40),
    defaultValue: "1.0",
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Versão vigente da Política de Trocas e Devoluções.",
  }),
  "checkout.enabled": defineSetting({
    key: "checkout.enabled",
    schema: z.boolean(),
    defaultValue: false,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.checkout_enabled",
    sensitive: false,
    pii: false,
    description: "Habilita criação de pedidos no checkout por unidade.",
  }),
  "unit.temporarilyClosed": defineSetting({
    key: "unit.temporarilyClosed",
    schema: z.boolean(),
    defaultValue: false,
    scope: "unit",
    fallbackToGlobal: false,
    action: "settings.unit_kill_switch",
    sensitive: false,
    pii: false,
    description: "Kill switch operacional de fechamento temporário da unidade.",
  }),
  "catalog.importMapping": defineSetting({
    key: "catalog.importMapping",
    schema: z.record(z.string(), z.string()),
    defaultValue: {} as Record<string, string>,
    scope: "global",
    action: "catalog.import_csv",
    sensitive: false,
    pii: false,
    description: "Mapeamento salvo de colunas para importação CSV do catálogo.",
  }),
  "stock.lowThreshold": defineSetting({
    key: "stock.lowThreshold",
    schema: z.number().int().min(0).max(1000),
    defaultValue: 3,
    scope: "global",
    action: "catalog.manage_taxonomy",
    sensitive: false,
    pii: false,
    description: "Limite de unidades disponíveis a partir do qual o produto aparece como estoque baixo.",
  }),
  "stock.safetyMargin": defineSetting({
    key: "stock.safetyMargin",
    schema: z.number().int().min(0).max(100),
    defaultValue: 0,
    scope: "global",
    action: "catalog.manage_taxonomy",
    sensitive: false,
    pii: false,
    description: "Margem de segurança descontada apenas na disponibilidade exibida na vitrine pública.",
  }),
  "stock.reviewStaleDays": defineSetting({
    key: "stock.reviewStaleDays",
    schema: z.number().int().min(1).max(365),
    defaultValue: 30,
    scope: "global",
    action: "catalog.manage_taxonomy",
    sensitive: false,
    pii: false,
    description: "Dias sem contagem para destacar um item na tela de revisão de estoque.",
  }),
  "stock.bigChangeConfirmPct": defineSetting({
    key: "stock.bigChangeConfirmPct",
    schema: z.number().int().min(10).max(1000),
    defaultValue: 50,
    scope: "global",
    action: "catalog.manage_taxonomy",
    sensitive: false,
    pii: false,
    description: "Percentual de variação de estoque que exige confirmação extra na revisão.",
  }),
  "orders.notifyEmails": defineSetting({
    key: "orders.notifyEmails",
    schema: z.array(emailValueSchema).max(20),
    defaultValue: [] as string[],
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.notification_manage",
    sensitive: false,
    pii: true,
    description: "Lista de e-mails internos notificados sobre novos pedidos.",
  }),
  "orders.confirmationMode": defineSetting({
    key: "orders.confirmationMode",
    schema: z.enum(["manual", "auto"]),
    defaultValue: "manual" as "manual" | "auto",
    scope: "global",
    action: "settings.confirmation_mode_manage",
    sensitive: false,
    pii: false,
    description: "Modo de confirmação de pedidos (manual pela equipe ou automático).",
  }),
  "orders.minAmountCents": defineSetting({
    key: "orders.minAmountCents",
    schema: z.number().int().min(0),
    defaultValue: 0,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Valor mínimo do pedido em centavos.",
  }),
  "orders.confirmSlaMinutes": defineSetting({
    key: "orders.confirmSlaMinutes",
    schema: z.number().int().min(1).max(1440),
    defaultValue: 60,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "SLA em minutos úteis para confirmação de pedido pela equipe (legado).",
  }),
  "orders.confirmationAlertMinutes": defineSetting({
    key: "orders.confirmationAlertMinutes",
    schema: z.number().int().min(1).max(1440),
    defaultValue: 30,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Alerta inicial em minutos úteis para pedido aguardando confirmação (aviso à unidade).",
  }),
  "orders.confirmationSlaMinutes": defineSetting({
    key: "orders.confirmationSlaMinutes",
    schema: z.number().int().min(1).max(1440),
    defaultValue: 60,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "SLA em minutos úteis para confirmação de pedido pela equipe (escalação).",
  }),
  "orders.paymentLinkTtlHours": defineSetting({
    key: "orders.paymentLinkTtlHours",
    schema: z.number().int().min(1).max(168),
    defaultValue: 12,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Validade do link de pagamento em horas.",
  }),
  "orders.pickupDeadlineDays": defineSetting({
    key: "orders.pickupDeadlineDays",
    schema: z.number().int().min(1).max(30),
    defaultValue: 5,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Prazo em dias para retirada do pedido pago na loja.",
  }),
  "orders.pendingExpiryHours": defineSetting({
    key: "orders.pendingExpiryHours",
    schema: z.number().int().min(1).max(168),
    defaultValue: 12,
    scope: "global",
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Horas úteis até um pedido pendente de confirmação expirar.",
  }),
  "orders.pickupHoldHours": defineSetting({
    key: "orders.pickupHoldHours",
    schema: z.number().int().min(1).max(720),
    defaultValue: 48,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Horas de reserva/guarda para retirada em loja.",
  }),
  "orders.paymentLinkTtlMinutes": defineSetting({
    key: "orders.paymentLinkTtlMinutes",
    schema: z.number().int().min(5).max(10_080),
    defaultValue: 720,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Validade do link de pagamento em minutos.",
  }),
  "orders.maxItemsPerOrder": defineSetting({
    key: "orders.maxItemsPerOrder",
    schema: z.number().int().min(1).max(200),
    defaultValue: 30,
    scope: "global",
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Número máximo de itens distintos por pedido.",
  }),
  "orders.maxOpenPerCustomer": defineSetting({
    key: "orders.maxOpenPerCustomer",
    schema: z.number().int().min(1).max(50),
    defaultValue: 5,
    scope: "global",
    action: "settings.order_policy_manage",
    sensitive: false,
    pii: false,
    description: "Número máximo de pedidos em aberto por cliente.",
  }),
  "privacy.cpfRetentionDays": defineSetting({
    key: "privacy.cpfRetentionDays",
    schema: z.number().int().min(1).max(3650),
    defaultValue: 30,
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Dias de retenção do CPF na nota após conclusão/cancelamento do pedido.",
  }),
  "payment.pixEnabled": defineSetting({
    key: "payment.pixEnabled",
    schema: z.boolean(),
    defaultValue: true,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Habilita pagamento via Pix.",
  }),
  "payment.cardEnabled": defineSetting({
    key: "payment.cardEnabled",
    schema: z.boolean(),
    defaultValue: true,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Habilita pagamento com cartão online.",
  }),
  "payment.payAtStoreEnabled": defineSetting({
    key: "payment.payAtStoreEnabled",
    schema: z.boolean(),
    defaultValue: true,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Habilita pagamento na retirada na loja.",
  }),
  "payment.maxInstallments": defineSetting({
    key: "payment.maxInstallments",
    schema: z.number().int().min(1).max(12),
    defaultValue: 3,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Número máximo de parcelas no cartão.",
  }),
  "payments.pix.enabled": defineSetting({
    key: "payments.pix.enabled",
    schema: z.boolean(),
    defaultValue: false,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Habilita pagamento online via Pix (Fase 3b).",
  }),
  "payments.card.enabled": defineSetting({
    key: "payments.card.enabled",
    schema: z.boolean(),
    defaultValue: false,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Habilita pagamento online com cartão de crédito (Fase 3c).",
  }),
  "payments.pix.provider": defineSetting({
    key: "payments.pix.provider",
    schema: z.enum(["pagbank", "cielo", "fake"]),
    defaultValue: "pagbank" as "pagbank" | "cielo" | "fake",
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Provedor ativo para pagamentos via Pix (fake apenas fora de produção).",
  }),
  "payments.card.provider": defineSetting({
    key: "payments.card.provider",
    schema: z.enum(["pagbank", "cielo", "fake"]),
    defaultValue: "pagbank" as "pagbank" | "cielo" | "fake",
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Provedor ativo para pagamentos com cartão (fake apenas fora de produção).",
  }),
  "payments.card.maxInstallments": defineSetting({
    key: "payments.card.maxInstallments",
    schema: z.number().int().min(1).max(12),
    defaultValue: 3,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Número máximo de parcelas sem juros no cartão de crédito.",
  }),
  "payments.card.minInstallmentCents": defineSetting({
    key: "payments.card.minInstallmentCents",
    schema: z.number().int().min(100).max(100_000),
    defaultValue: 2000,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Valor mínimo por parcela (em centavos) para parcelamento no cartão.",
  }),
  "payments.card.statementDescriptor": defineSetting({
    key: "payments.card.statementDescriptor",
    schema: z
      .string()
      .trim()
      .min(1, "Informe a descrição na fatura.")
      .max(13, "Descrição na fatura deve ter no máximo 13 caracteres."),
    defaultValue: "SANTA LUZIA",
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Texto exibido na fatura do cartão do cliente (máx. 13 caracteres).",
  }),
  "payments.pixTtlMinutes": defineSetting({
    key: "payments.pixTtlMinutes",
    schema: z.number().int().min(5).max(1440),
    defaultValue: 30,
    scope: "global",
    action: "settings.payment_manage",
    sensitive: false,
    pii: false,
    description: "Validade em minutos de cada cobrança Pix gerada.",
  }),
  "notifications.webhookUrl": defineSetting({
    key: "notifications.webhookUrl",
    schema: z
      .string()
      .trim()
      .max(300)
      .transform((v) => (v.length === 0 ? null : v))
      .nullable()
      .refine(
        (v) => v === null || z.url().safeParse(v).success,
        "URL inválida.",
      ),
    defaultValue: null as string | null,
    scope: "global",
    action: "settings.notification_manage",
    sensitive: true,
    pii: false,
    description: "Endpoint interno opcional para alertas operacionais (mascarado na auditoria).",
  }),
  "delivery.enabled": defineSetting({
    key: "delivery.enabled",
    schema: z.boolean(),
    defaultValue: false,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.delivery_manage",
    sensitive: false,
    pii: false,
    description: "Habilita entrega em domicílio na unidade.",
  }),
  "delivery.allowedIbgeCodes": defineSetting({
    key: "delivery.allowedIbgeCodes",
    schema: z
      .array(
        z
          .string()
          .trim()
          .regex(/^\d{7}$/, "Código IBGE deve conter exatamente 7 dígitos."),
      )
      .min(1, "Informe ao menos um código IBGE permitido.")
      .max(20, "Informe no máximo 20 códigos IBGE."),
    defaultValue: ["4218707"] as string[],
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description:
      "Códigos IBGE de municípios atendidos pela entrega (Tubarão: 4218707 — confirmar).",
  }),
  "delivery.maxDistanceM": defineSetting({
    key: "delivery.maxDistanceM",
    schema: z
      .number()
      .int("Distância máxima deve ser um número inteiro em metros.")
      .min(0, "Distância máxima não pode ser negativa.")
      .max(100_000, "Distância máxima não pode exceder 100.000 m."),
    defaultValue: 0,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.delivery_manage",
    sensitive: false,
    pii: false,
    description: "Raio máximo de entrega em metros para a unidade.",
  }),
  "delivery.freeAboveCents": defineSetting({
    key: "delivery.freeAboveCents",
    schema: z
      .number()
      .int("Valor para frete grátis deve ser inteiro em centavos.")
      .min(0, "Valor para frete grátis não pode ser negativo.")
      .max(10_000_000, "Valor para frete grátis excede o limite permitido.")
      .nullable(),
    defaultValue: null as number | null,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.delivery_manage",
    sensitive: false,
    pii: false,
    description:
      "Subtotal mínimo (em centavos) para frete grátis. Nulo desativa frete grátis.",
  }),
  "delivery.minFeeCents": defineSetting({
    key: "delivery.minFeeCents",
    schema: z
      .number()
      .int("Frete mínimo deve ser um número inteiro em centavos.")
      .min(0, "Frete mínimo não pode ser negativo.")
      .max(1_000_000, "Frete mínimo excede o limite permitido."),
    defaultValue: 0,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.delivery_manage",
    sensitive: false,
    pii: false,
    description: "Valor mínimo de frete em centavos (piso para entregas cobradas).",
  }),
  "delivery.leadTimeMinutes": defineSetting({
    key: "delivery.leadTimeMinutes",
    schema: z
      .number()
      .int("Tempo de preparo deve ser um número inteiro em minutos.")
      .min(0, "Tempo de preparo não pode ser negativo.")
      .max(1440, "Tempo de preparo não pode exceder 1440 minutos."),
    defaultValue: 90,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.delivery_manage",
    sensitive: false,
    pii: false,
    description:
      "Antecedência mínima em minutos entre o pedido e o início da janela de entrega.",
  }),
  "delivery.cutoffMinutes": defineSetting({
    key: "delivery.cutoffMinutes",
    schema: z
      .number()
      .int("Tempo de corte deve ser um número inteiro em minutos.")
      .min(0, "Tempo de corte não pode ser negativo.")
      .max(1440, "Tempo de corte não pode exceder 1440 minutos."),
    defaultValue: 30,
    scope: "unit",
    fallbackToGlobal: true,
    action: "settings.delivery_manage",
    sensitive: false,
    pii: false,
    description:
      "Minutos antes do fim do expediente do dia após os quais não há janelas para o mesmo dia.",
  }),
  "delivery.distanceProvider": defineSetting({
    key: "delivery.distanceProvider",
    schema: z.enum(["ors", "google"]),
    defaultValue: "ors" as "ors" | "google",
    scope: "global",
    action: "settings.legal_manage",
    sensitive: false,
    pii: false,
    description: "Provedor de geocodificação e distância de rota (F3d-02).",
  }),
  "delivery.approxMarginM": defineSetting({
    key: "delivery.approxMarginM",
    schema: z
      .number()
      .int("Margem aproximada deve ser um número inteiro em metros.")
      .min(0, "Margem aproximada não pode ser negativa.")
      .max(10_000, "Margem aproximada não pode exceder 10.000 m."),
    defaultValue: 500,
    scope: "global",
    action: "settings.delivery_manage",
    sensitive: false,
    pii: false,
    description:
      "Margem adicional em metros aplicada quando a distância é aproximada (F3d-02).",
  }),
} as const;

export type SettingKey = keyof typeof SETTINGS_REGISTRY;

export type SettingValue<K extends SettingKey> = z.infer<
  (typeof SETTINGS_REGISTRY)[K]["schema"]
>;

export const SETTING_KEYS = Object.keys(SETTINGS_REGISTRY) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTINGS_REGISTRY, key);
}

export function getSettingDefinition<K extends SettingKey>(
  key: K,
): (typeof SETTINGS_REGISTRY)[K];
export function getSettingDefinition(key: string): SettingDefinition | null;
export function getSettingDefinition(key: string): SettingDefinition | null {
  if (!isSettingKey(key)) {
    return null;
  }
  return SETTINGS_REGISTRY[key];
}
