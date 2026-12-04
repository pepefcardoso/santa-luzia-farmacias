"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { buildStoreReadinessProbes } from "@/app/_composition/readiness";
import { err, isErr, isOk, ok } from "@/lib/result";
import { withStaffAction } from "@/modules/identity/commands";
import {
  createUnitClosure,
  deleteUnitClosure,
  replaceUnitHours,
  setSetting,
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
});

export const saveStoreLegalAction = withStaffAction(
  "settings.legal_manage",
  saveStoreLegalFormSchema,
  async ({ actor, input }) => {
    const entries: Array<{
      key: SettingKey;
      value: string | null;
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
    ];

    for (const item of entries) {
      const res = await setSetting(actor, item.key, item.value, {
        expectedVersion: item.expectedVersion,
      });
      if (isErr(res)) {
        return res;
      }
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

    for (const item of entries) {
      const res = await setSetting(actor, item.key, item.value, {
        expectedVersion: item.expectedVersion,
      });
      if (isErr(res)) {
        return res;
      }
    }

    revalidatePath("/admin/configuracoes");
    return ok({ saved: true });
  },
  { entityType: "app_setting", audit: false },
);
