"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { refreshActiveCardCspOrigins } from "@/app/_composition/payments-csp";
import {
  buildCheckoutReadinessProbes,
  buildStoreReadinessProbes,
} from "@/app/_composition/readiness";
import { err, isErr, isOk, ok } from "@/lib/result";
import {
  replaceDeliveryFeeBands,
  replaceDeliverySlotRules,
} from "@/modules/fulfillment/commands";
import { withStaffAction } from "@/modules/identity/commands";
import {
  getPaymentCredentialsSummary,
  hasProviderCredentials,
} from "@/modules/payments/queries";
import {
  createUnitClosure,
  deleteUnitClosure,
  replaceUnitHours,
  setSetting,
  setSettings,
  updateUnitProfile,
} from "@/modules/settings/commands";
import type { SettingKey } from "@/modules/settings/dto";

const boolFromForm = z
  .union([z.boolean(), z.enum(["true", "false", "on", ""])])
  .optional()
  .transform((v) => v === true || v === "true" || v === "on");

const versionFromForm = z.coerce.number().int().min(0);

const saveStoreLegalFormSchema = z.object({
  noticeBanner: z.string().optional().default(""),
  noticeBannerVersion: versionFromForm,
  legalName: z.string().optional().default(""),
  legalNameVersion: versionFromForm,
  cnpj: z.string().optional().default(""),
  cnpjVersion: versionFromForm,
  afe: z.string().optional().default(""),
  afeVersion: versionFromForm,
  sanitaryLicense: z.string().optional().default(""),
  sanitaryLicenseVersion: versionFromForm,
  rtName: z.string().optional().default(""),
  rtNameVersion: versionFromForm,
  rtCrf: z.string().optional().default(""),
  rtCrfVersion: versionFromForm,
  dpoEmail: z.string().optional().default(""),
  dpoEmailVersion: versionFromForm,
  termsVersion: z.string().trim().min(1).max(40),
  termsVersionVer: versionFromForm,
  privacyVersion: z.string().trim().min(1).max(40),
  privacyVersionVer: versionFromForm,
  returnsVersion: z.string().trim().min(1).max(40),
  returnsVersionVer: versionFromForm,
  cpfRetentionDays: z.coerce
    .number()
    .int("Informe um número inteiro de dias.")
    .min(1, "Retenção mínima é de 1 dia.")
    .max(3650, "Retenção máxima é de 3650 dias."),
  cpfRetentionDaysVersion: versionFromForm,
  indexingEnabled: boolFromForm,
  indexingEnabledVersion: versionFromForm,
});

export const saveStoreLegalAction = withStaffAction(
  "settings.legal_manage",
  saveStoreLegalFormSchema,
  async ({ actor, input }) => {
    const entries: Array<{
      key: SettingKey;
      value: string | number | boolean | null;
      expectedVersion: number;
    }> = [
      {
        key: "store.noticeBanner",
        value: input.noticeBanner.trim() || null,
        expectedVersion: input.noticeBannerVersion,
      },
      {
        key: "store.legal.legalName",
        value: input.legalName.trim() || null,
        expectedVersion: input.legalNameVersion,
      },
      {
        key: "store.legal.cnpj",
        value: input.cnpj.trim() || null,
        expectedVersion: input.cnpjVersion,
      },
      {
        key: "store.legal.afe",
        value: input.afe.trim() || null,
        expectedVersion: input.afeVersion,
      },
      {
        key: "store.legal.sanitaryLicense",
        value: input.sanitaryLicense.trim() || null,
        expectedVersion: input.sanitaryLicenseVersion,
      },
      {
        key: "store.legal.rtName",
        value: input.rtName.trim() || null,
        expectedVersion: input.rtNameVersion,
      },
      {
        key: "store.legal.rtCrf",
        value: input.rtCrf.trim() || null,
        expectedVersion: input.rtCrfVersion,
      },
      {
        key: "store.legal.dpoEmail",
        value: input.dpoEmail.trim() || null,
        expectedVersion: input.dpoEmailVersion,
      },
      {
        key: "legal.termsVersion",
        value: input.termsVersion,
        expectedVersion: input.termsVersionVer,
      },
      {
        key: "legal.privacyVersion",
        value: input.privacyVersion,
        expectedVersion: input.privacyVersionVer,
      },
      {
        key: "legal.returnsVersion",
        value: input.returnsVersion,
        expectedVersion: input.returnsVersionVer,
      },
      {
        key: "privacy.cpfRetentionDays",
        value: input.cpfRetentionDays,
        expectedVersion: input.cpfRetentionDaysVersion,
      },
      {
        key: "store.indexingEnabled",
        value: input.indexingEnabled,
        expectedVersion: input.indexingEnabledVersion,
      },
    ];

    const res = await setSettings(actor, entries);
    if (isErr(res)) {
      return res;
    }

    revalidatePath("/admin/configuracoes");
    return ok({ saved: true });
  },
  { entityType: "app_setting", audit: false },
);

const saveStoreEnabledFormSchema = z.object({
  enabled: boolFromForm,
  expectedVersion: versionFromForm,
});

export const saveStoreEnabledAction = withStaffAction(
  "settings.store_enabled",
  saveStoreEnabledFormSchema,
  async ({ actor, input }) => {
    const res = await setSetting(actor, "store.enabled", input.enabled, {
      expectedVersion: input.expectedVersion,
      readinessProbes: buildStoreReadinessProbes(),
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  { entityType: "app_setting", audit: false },
);

const saveCheckoutEnabledFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  enabled: boolFromForm,
  expectedVersion: versionFromForm,
});

export const saveCheckoutEnabledAction = withStaffAction(
  "settings.checkout_enabled",
  saveCheckoutEnabledFormSchema,
  async ({ actor, input }) => {
    const res = await setSetting(actor, "checkout.enabled", input.enabled, {
      unitId: input.unitId,
      expectedVersion: input.expectedVersion,
      checkoutReadinessProbes: buildCheckoutReadinessProbes(),
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  {
    entityType: "app_setting",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const saveUnitProfileFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  legalName: z.string().trim().max(200).optional().default(""),
  cnpj: z.string().trim().max(18).optional().default(""),
  addressLine: z.string().trim().min(3).max(240),
  neighborhood: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(120),
  state: z.string().trim().length(2),
  cep: z.string().trim().min(8).max(10),
  phone: z.string().trim().min(8).max(20),
  whatsapp: z.string().trim().min(8).max(20),
  email: z.string().trim().optional().default(""),
  pickupEnabled: boolFromForm,
  deliveryEnabled: boolFromForm,
  notes: z.string().trim().max(500).optional().default(""),
});

export const saveUnitProfileAction = withStaffAction(
  "settings.units_manage",
  saveUnitProfileFormSchema,
  async ({ actor, input }) => {
    const res = await updateUnitProfile(actor, {
      unitId: input.unitId,
      legalName: input.legalName || null,
      cnpj: input.cnpj || null,
      addressLine: input.addressLine,
      neighborhood: input.neighborhood,
      city: input.city,
      state: input.state,
      cep: input.cep,
      phone: input.phone,
      whatsapp: input.whatsapp,
      email: input.email || null,
      pickupEnabled: input.pickupEnabled,
      deliveryEnabled: input.deliveryEnabled,
      notes: input.notes || null,
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
      revalidatePath("/admin");
    }
    return res;
  },
  {
    entityType: "unit_profile",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const saveUnitHoursFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  intervalsJson: z.string().min(2),
});

export const saveUnitHoursAction = withStaffAction(
  "settings.units_manage",
  saveUnitHoursFormSchema,
  async ({ actor, input }) => {
    let intervals: unknown;
    try {
      intervals = JSON.parse(input.intervalsJson);
    } catch {
      return err({
        code: "VALIDATION_ERROR",
        message: "Formato de horários inválido.",
      });
    }

    const res = await replaceUnitHours(actor, {
      unitId: input.unitId,
      intervals: intervals as Array<{
        weekday: number;
        opens: string;
        closes: string;
      }>,
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  {
    entityType: "unit_hours",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const addUnitClosureFormSchema = z.object({
  unitId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (!v || v === "all" ? null : v)),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."),
  closedAllDay: boolFromForm,
  opens: z.string().trim().optional().default(""),
  closes: z.string().trim().optional().default(""),
  reason: z.string().trim().min(2, "Informe o motivo.").max(200),
});

export const addUnitClosureAction = withStaffAction(
  "settings.units_manage",
  addUnitClosureFormSchema,
  async ({ actor, input }) => {
    const res = await createUnitClosure(actor, {
      unitId: input.unitId,
      date: input.date,
      opens: input.closedAllDay ? null : input.opens || null,
      closes: input.closedAllDay ? null : input.closes || null,
      reason: input.reason,
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  {
    entityType: "unit_closure",
    getUnitId: (input) => input.unitId ?? undefined,
    audit: false,
  },
);

const removeUnitClosureFormSchema = z.object({
  closureId: z.uuid("Exceção inválida."),
  unitId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (!v ? null : v)),
});

export const removeUnitClosureAction = withStaffAction(
  "settings.units_manage",
  removeUnitClosureFormSchema,
  async ({ actor, input }) => {
    const res = await deleteUnitClosure(actor, { closureId: input.closureId });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  {
    entityType: "unit_closure",
    getUnitId: (input) => input.unitId ?? undefined,
    audit: false,
  },
);

const saveStockSettingsFormSchema = z.object({
  lowThreshold: z.coerce.number().int().min(0).max(1000),
  lowThresholdVersion: versionFromForm,
  safetyMargin: z.coerce.number().int().min(0).max(100),
  safetyMarginVersion: versionFromForm,
  reviewStaleDays: z.coerce.number().int().min(1).max(365),
  reviewStaleDaysVersion: versionFromForm,
  bigChangeConfirmPct: z.coerce.number().int().min(10).max(1000),
  bigChangeConfirmPctVersion: versionFromForm,
});

export const saveStockSettingsAction = withStaffAction(
  "catalog.manage_taxonomy",
  saveStockSettingsFormSchema,
  async ({ actor, input }) => {
    const entries: Array<{
      key: SettingKey;
      value: number;
      expectedVersion: number;
    }> = [
      {
        key: "stock.lowThreshold",
        value: input.lowThreshold,
        expectedVersion: input.lowThresholdVersion,
      },
      {
        key: "stock.safetyMargin",
        value: input.safetyMargin,
        expectedVersion: input.safetyMarginVersion,
      },
      {
        key: "stock.reviewStaleDays",
        value: input.reviewStaleDays,
        expectedVersion: input.reviewStaleDaysVersion,
      },
      {
        key: "stock.bigChangeConfirmPct",
        value: input.bigChangeConfirmPct,
        expectedVersion: input.bigChangeConfirmPctVersion,
      },
    ];

    const res = await setSettings(actor, entries);
    if (isErr(res)) {
      return res;
    }

    revalidatePath("/admin/configuracoes");
    return ok({ saved: true });
  },
  { entityType: "app_setting", audit: false },
);

const saveUnitOrderPolicyFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  minAmountCents: z.coerce.number().int().min(0),
  minAmountCentsVersion: versionFromForm,
  confirmSlaMinutes: z.coerce.number().int().min(1).max(1440),
  confirmSlaMinutesVersion: versionFromForm,
  pendingExpiryHours: z.coerce.number().int().min(1).max(168),
  pendingExpiryHoursVersion: versionFromForm,
  pickupHoldHours: z.coerce.number().int().min(1).max(720),
  pickupHoldHoursVersion: versionFromForm,
  paymentLinkTtlMinutes: z.coerce.number().int().min(5).max(10_080),
  paymentLinkTtlMinutesVersion: versionFromForm,
});

export const saveUnitOrderPolicyAction = withStaffAction(
  "settings.order_policy_manage",
  saveUnitOrderPolicyFormSchema,
  async ({ actor, input }) => {
    const entries: Array<{
      key: SettingKey;
      value: number;
      expectedVersion: number;
    }> = [
      {
        key: "orders.minAmountCents",
        value: input.minAmountCents,
        expectedVersion: input.minAmountCentsVersion,
      },
      {
        key: "orders.confirmSlaMinutes",
        value: input.confirmSlaMinutes,
        expectedVersion: input.confirmSlaMinutesVersion,
      },
      {
        key: "orders.pendingExpiryHours",
        value: input.pendingExpiryHours,
        expectedVersion: input.pendingExpiryHoursVersion,
      },
      {
        key: "orders.pickupHoldHours",
        value: input.pickupHoldHours,
        expectedVersion: input.pickupHoldHoursVersion,
      },
      {
        key: "orders.paymentLinkTtlMinutes",
        value: input.paymentLinkTtlMinutes,
        expectedVersion: input.paymentLinkTtlMinutesVersion,
      },
    ];

    const res = await setSettings(
      actor,
      entries.map((item) => ({
        key: item.key,
        value: item.value,
        unitId: input.unitId,
        expectedVersion: item.expectedVersion,
      })),
    );
    if (isErr(res)) {
      return res;
    }

    revalidatePath("/admin/configuracoes");
    revalidatePath("/admin/pedidos");
    return ok({ saved: true });
  },
  {
    entityType: "app_setting",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const saveUnitOrderNotifyEmailsFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  notifyEmailsText: z.string().max(2000).optional().default(""),
  notifyEmailsVersion: versionFromForm,
});

export const saveUnitOrderNotifyEmailsAction = withStaffAction(
  "settings.notification_manage",
  saveUnitOrderNotifyEmailsFormSchema,
  async ({ actor, input }) => {
    const emails = input.notifyEmailsText
      .split(/[\n,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0);

    const res = await setSetting(actor, "orders.notifyEmails", emails, {
      unitId: input.unitId,
      expectedVersion: input.notifyEmailsVersion,
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  {
    entityType: "app_setting",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const saveGlobalOrderPolicyFormSchema = z.object({
  maxItemsPerOrder: z.coerce.number().int().min(1).max(200),
  maxItemsPerOrderVersion: versionFromForm,
  maxOpenPerCustomer: z.coerce.number().int().min(1).max(50),
  maxOpenPerCustomerVersion: versionFromForm,
  confirmationMode: z.enum(["manual", "auto"]),
  confirmationModeVersion: versionFromForm,
});

export const saveGlobalOrderPolicyAction = withStaffAction(
  "settings.confirmation_mode_manage",
  saveGlobalOrderPolicyFormSchema,
  async ({ actor, input }) => {
    const entries: Array<{
      key: SettingKey;
      value: number | "manual" | "auto";
      expectedVersion: number;
    }> = [
      {
        key: "orders.maxItemsPerOrder",
        value: input.maxItemsPerOrder,
        expectedVersion: input.maxItemsPerOrderVersion,
      },
      {
        key: "orders.maxOpenPerCustomer",
        value: input.maxOpenPerCustomer,
        expectedVersion: input.maxOpenPerCustomerVersion,
      },
      {
        key: "orders.confirmationMode",
        value: input.confirmationMode,
        expectedVersion: input.confirmationModeVersion,
      },
    ];

    const res = await setSettings(actor, entries);
    if (isErr(res)) {
      return res;
    }

    revalidatePath("/admin/configuracoes");
    return ok({ saved: true });
  },
  { entityType: "app_setting", audit: false },
);

const savePaymentSettingsFormSchema = z.object({
  payAtStoreEnabled: boolFromForm,
  payAtStoreEnabledVersion: versionFromForm.default(0),
  pixEnabled: boolFromForm,
  pixEnabledVersion: versionFromForm,
  cardEnabled: boolFromForm,
  cardEnabledVersion: versionFromForm,
  pixProvider: z.enum(["pagbank", "cielo", "fake"]),
  pixProviderVersion: versionFromForm,
  cardProvider: z.enum(["pagbank", "cielo", "fake"]),
  cardProviderVersion: versionFromForm,
  pixTtlMinutes: z.coerce.number().int().min(5).max(1440),
  pixTtlMinutesVersion: versionFromForm,
  cardMaxInstallments: z.coerce.number().int().min(1).max(12).default(3),
  cardMaxInstallmentsVersion: versionFromForm.default(0),
  cardMinInstallmentCents: z.coerce
    .number()
    .int()
    .min(100)
    .max(100_000)
    .default(2000),
  cardMinInstallmentCentsVersion: versionFromForm.default(0),
  cardStatementDescriptor: z
    .string()
    .trim()
    .min(1, "Informe a descrição na fatura.")
    .max(13, "Descrição na fatura deve ter no máximo 13 caracteres.")
    .default("SANTA LUZIA"),
  cardStatementDescriptorVersion: versionFromForm.default(0),
});

export const savePaymentSettingsAction = withStaffAction(
  "settings.payment_manage",
  savePaymentSettingsFormSchema,
  async ({ actor, input }) => {
    const creds = getPaymentCredentialsSummary();

    if (
      creds.isProduction &&
      (input.pixProvider === "fake" || input.cardProvider === "fake")
    ) {
      return err({
        code: "VALIDATION_ERROR",
        message: "O provedor de testes (fake) não pode ser usado em produção.",
      });
    }

    if (input.pixEnabled && !hasProviderCredentials(input.pixProvider)) {
      return err({
        code: "VALIDATION_ERROR",
        message: `Não é possível habilitar Pix online: credenciais do provedor "${input.pixProvider}" não estão configuradas.`,
      });
    }

    if (input.cardEnabled && !hasProviderCredentials(input.cardProvider)) {
      return err({
        code: "VALIDATION_ERROR",
        message: `Não é possível habilitar cartão online: credenciais do provedor "${input.cardProvider}" não estão configuradas.`,
      });
    }

    const entries: Array<{
      key: SettingKey;
      value: boolean | number | string;
      expectedVersion: number;
    }> = [
      {
        key: "payments.pix.provider",
        value: input.pixProvider,
        expectedVersion: input.pixProviderVersion,
      },
      {
        key: "payments.card.provider",
        value: input.cardProvider,
        expectedVersion: input.cardProviderVersion,
      },
      {
        key: "payments.pixTtlMinutes",
        value: input.pixTtlMinutes,
        expectedVersion: input.pixTtlMinutesVersion,
      },
      {
        key: "payments.card.maxInstallments",
        value: input.cardMaxInstallments,
        expectedVersion: input.cardMaxInstallmentsVersion,
      },
      {
        key: "payments.card.minInstallmentCents",
        value: input.cardMinInstallmentCents,
        expectedVersion: input.cardMinInstallmentCentsVersion,
      },
      {
        key: "payments.card.statementDescriptor",
        value: input.cardStatementDescriptor,
        expectedVersion: input.cardStatementDescriptorVersion,
      },
      {
        key: "payment.payAtStoreEnabled",
        value: input.payAtStoreEnabled,
        expectedVersion: input.payAtStoreEnabledVersion,
      },
      {
        key: "payments.pix.enabled",
        value: input.pixEnabled,
        expectedVersion: input.pixEnabledVersion,
      },
      {
        key: "payments.card.enabled",
        value: input.cardEnabled,
        expectedVersion: input.cardEnabledVersion,
      },
    ];

    const res = await setSettings(actor, entries);
    if (isErr(res)) {
      return res;
    }

    await refreshActiveCardCspOrigins({ force: true });
    revalidatePath("/admin/configuracoes");
    return ok({ saved: true });
  },
  { entityType: "app_setting", audit: false },
);

const optionalNonNegativeIntFromForm = z
  .string()
  .trim()
  .optional()
  .default("")
  .transform((raw, ctx): number | null => {
    if (raw === "") return null;
    if (!/^\d+$/.test(raw)) {
      ctx.addIssue({
        code: "custom",
        message: "Informe um número inteiro não negativo em centavos.",
      });
      return z.NEVER;
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      ctx.addIssue({
        code: "custom",
        message: "Valor inválido em centavos.",
      });
      return z.NEVER;
    }
    return parsed;
  });

const saveDeliverySettingsFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  enabled: boolFromForm,
  enabledVersion: versionFromForm,
  maxDistanceM: z.coerce
    .number()
    .int("Distância máxima deve ser um inteiro em metros.")
    .min(0, "Distância máxima não pode ser negativa.")
    .max(100_000, "Distância máxima não pode exceder 100.000 m."),
  maxDistanceMVersion: versionFromForm,
  minFeeCents: z.coerce
    .number()
    .int("Frete mínimo deve ser inteiro em centavos.")
    .min(0, "Frete mínimo não pode ser negativo.")
    .max(1_000_000, "Frete mínimo excede o limite permitido."),
  minFeeCentsVersion: versionFromForm,
  freeAboveCents: optionalNonNegativeIntFromForm,
  freeAboveCentsVersion: versionFromForm,
  leadTimeMinutes: z.coerce
    .number()
    .int("Tempo de preparo deve ser inteiro em minutos.")
    .min(0, "Tempo de preparo não pode ser negativo.")
    .max(1440, "Tempo de preparo não pode exceder 1440 minutos."),
  leadTimeMinutesVersion: versionFromForm,
  cutoffMinutes: z.coerce
    .number()
    .int("Tempo de corte deve ser inteiro em minutos.")
    .min(0, "Tempo de corte não pode ser negativo.")
    .max(1440, "Tempo de corte não pode exceder 1440 minutos."),
  cutoffMinutesVersion: versionFromForm,
});

export const saveDeliverySettingsAction = withStaffAction(
  "settings.delivery_manage",
  saveDeliverySettingsFormSchema,
  async ({ actor, input }) => {
    const res = await setSettings(actor, [
      {
        key: "delivery.enabled",
        value: input.enabled,
        unitId: input.unitId,
        expectedVersion: input.enabledVersion,
      },
      {
        key: "delivery.maxDistanceM",
        value: input.maxDistanceM,
        unitId: input.unitId,
        expectedVersion: input.maxDistanceMVersion,
      },
      {
        key: "delivery.minFeeCents",
        value: input.minFeeCents,
        unitId: input.unitId,
        expectedVersion: input.minFeeCentsVersion,
      },
      {
        key: "delivery.freeAboveCents",
        value: input.freeAboveCents,
        unitId: input.unitId,
        expectedVersion: input.freeAboveCentsVersion,
      },
      {
        key: "delivery.leadTimeMinutes",
        value: input.leadTimeMinutes,
        unitId: input.unitId,
        expectedVersion: input.leadTimeMinutesVersion,
      },
      {
        key: "delivery.cutoffMinutes",
        value: input.cutoffMinutes,
        unitId: input.unitId,
        expectedVersion: input.cutoffMinutesVersion,
      },
    ]);

    if (isErr(res)) {
      return res;
    }

    revalidatePath("/admin/configuracoes");
    return ok({ saved: true });
  },
  {
    entityType: "app_setting",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const saveDeliveryAllowedIbgeFormSchema = z.object({
  codesText: z.string().trim().min(1, "Informe ao menos um código IBGE."),
  expectedVersion: versionFromForm,
});

export const saveDeliveryAllowedIbgeAction = withStaffAction(
  "settings.legal_manage",
  saveDeliveryAllowedIbgeFormSchema,
  async ({ actor, input }) => {
    const codes = input.codesText
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const res = await setSetting(actor, "delivery.allowedIbgeCodes", codes, {
      expectedVersion: input.expectedVersion,
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  { entityType: "app_setting", audit: false },
);

const saveDeliveryFeeBandsFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  bandsJson: z.string().min(2),
});

export const saveDeliveryFeeBandsAction = withStaffAction(
  "settings.delivery_manage",
  saveDeliveryFeeBandsFormSchema,
  async ({ actor, input }) => {
    let parsedBands: unknown;
    try {
      parsedBands = JSON.parse(input.bandsJson);
    } catch {
      return err({
        code: "VALIDATION_ERROR",
        message: "Formato das faixas de frete inválido.",
      });
    }

    if (!Array.isArray(parsedBands)) {
      return err({
        code: "VALIDATION_ERROR",
        message: "Lista de faixas de frete inválida.",
      });
    }

    const res = await replaceDeliveryFeeBands(actor, {
      unitId: input.unitId,
      bands: parsedBands,
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  {
    entityType: "delivery_fee_band",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);

const saveDeliverySlotRulesFormSchema = z.object({
  unitId: z.uuid("Unidade inválida."),
  rulesJson: z.string().min(2),
});

export const saveDeliverySlotRulesAction = withStaffAction(
  "settings.delivery_manage",
  saveDeliverySlotRulesFormSchema,
  async ({ actor, input }) => {
    let parsedRules: unknown;
    try {
      parsedRules = JSON.parse(input.rulesJson);
    } catch {
      return err({
        code: "VALIDATION_ERROR",
        message: "Formato das regras de janela inválido.",
      });
    }

    if (!Array.isArray(parsedRules)) {
      return err({
        code: "VALIDATION_ERROR",
        message: "Lista de regras de janela inválida.",
      });
    }

    const res = await replaceDeliverySlotRules(actor, {
      unitId: input.unitId,
      rules: parsedRules,
    });
    if (isOk(res)) {
      revalidatePath("/admin/configuracoes");
    }
    return res;
  },
  {
    entityType: "delivery_slot_rule",
    getUnitId: (input) => input.unitId,
    audit: false,
  },
);
