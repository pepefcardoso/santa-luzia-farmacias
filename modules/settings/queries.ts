import "server-only";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { normalizeTimeHHMM } from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import type {
  SettingRecordDto,
  UnitClosureDto,
  UnitHourIntervalDto,
  UnitProfileDto,
} from "./dto";
import {
  getSettingDefinition,
  type SettingKey,
  type SettingValue,
} from "./registry";
import {
  appSetting,
  GLOBAL_SCOPE_ID,
  unitClosure,
  unitHours,
  unitProfile,
} from "./schema";

export interface GetSettingOptions {
  unitId?: string;
  db?: DbExecutor;
  /** Set true to skip Next.js data cache (e.g. admin forms needing fresh version). */
  fresh?: boolean;
}

export function settingCacheTags(key: SettingKey, unitId?: string): string[] {
  const tags = ["settings", `settings:${key}`];
  if (unitId) {
    tags.push(`settings:unit:${unitId}`);
  }
  return tags;
}

async function querySettingWithMetaUncached<K extends SettingKey>(
  key: K,
  unitId: string | undefined,
  db: DbExecutor,
): Promise<SettingRecordDto<SettingValue<K>>> {
  const def = getSettingDefinition(key);

  if (def.scope === "unit" && unitId) {
    const [unitRow] = await db
      .select()
      .from(appSetting)
      .where(
        and(
          eq(appSetting.key, key),
          eq(appSetting.scope, "unit"),
          eq(appSetting.scopeId, unitId),
        ),
      )
      .limit(1);

    if (unitRow) {
      const parsed = def.schema.safeParse(unitRow.value);
      return {
        key,
        scope: "unit",
        scopeId: unitId,
        value: (parsed.success ? parsed.data : def.defaultValue) as SettingValue<K>,
        version: unitRow.version,
        updatedBy: unitRow.updatedBy,
        updatedAt: unitRow.updatedAt.toISOString(),
        isDefault: false,
      };
    }

    if (def.fallbackToGlobal) {
      const [globalRow] = await db
        .select()
        .from(appSetting)
        .where(
          and(
            eq(appSetting.key, key),
            eq(appSetting.scope, "global"),
            eq(appSetting.scopeId, GLOBAL_SCOPE_ID),
          ),
        )
        .limit(1);

      if (globalRow) {
        const parsed = def.schema.safeParse(globalRow.value);
        return {
          key,
          scope: "global",
          scopeId: GLOBAL_SCOPE_ID,
          value: (parsed.success ? parsed.data : def.defaultValue) as SettingValue<K>,
          version: globalRow.version,
          updatedBy: globalRow.updatedBy,
          updatedAt: globalRow.updatedAt.toISOString(),
          isDefault: false,
        };
      }
    }

    return {
      key,
      scope: "unit",
      scopeId: unitId,
      value: def.defaultValue as SettingValue<K>,
      version: 0,
      updatedBy: null,
      updatedAt: null,
      isDefault: true,
    };
  }

  const [globalRow] = await db
    .select()
    .from(appSetting)
    .where(
      and(
        eq(appSetting.key, key),
        eq(appSetting.scope, "global"),
        eq(appSetting.scopeId, GLOBAL_SCOPE_ID),
      ),
    )
    .limit(1);

  if (globalRow) {
    const parsed = def.schema.safeParse(globalRow.value);
    return {
      key,
      scope: "global",
      scopeId: GLOBAL_SCOPE_ID,
      value: (parsed.success ? parsed.data : def.defaultValue) as SettingValue<K>,
      version: globalRow.version,
      updatedBy: globalRow.updatedBy,
      updatedAt: globalRow.updatedAt.toISOString(),
      isDefault: false,
    };
  }

  return {
    key,
    scope: "global",
    scopeId: GLOBAL_SCOPE_ID,
    value: def.defaultValue as SettingValue<K>,
    version: 0,
    updatedBy: null,
    updatedAt: null,
    isDefault: true,
  };
}

/**
 * Reads a typed setting with metadata (version, scope, updatedAt).
 * Uses Next.js cache tags in runtime requests and falls back cleanly outside Next cache contexts.
 */
export async function getSettingWithMeta<K extends SettingKey>(
  key: K,
  options?: GetSettingOptions,
): Promise<SettingRecordDto<SettingValue<K>>> {
  if (options?.db || options?.fresh) {
    return querySettingWithMetaUncached(key, options?.unitId, options?.db ?? getDb());
  }

  try {
    const cached = unstable_cache(
      async () => querySettingWithMetaUncached(key, options?.unitId, getDb()),
      ["app_setting", key, options?.unitId ?? GLOBAL_SCOPE_ID],
      { tags: settingCacheTags(key, options?.unitId), revalidate: 300 },
    );
    return await cached();
  } catch {
    // Outside Next.js request/incrementalCache lifecycle (e.g. Vitest or CLI scripts)
    return querySettingWithMetaUncached(key, options?.unitId, getDb());
  }
}

/**
 * Official typed accessor for application settings (ADR-005, AGENTS.md Invariant 4).
 */
export async function getSetting<K extends SettingKey>(
  key: K,
  options?: GetSettingOptions,
): Promise<SettingValue<K>> {
  const record = await getSettingWithMeta(key, options);
  return record.value;
}

export async function listUnitProfiles(options?: {
  unitIds?: readonly string[];
  db?: DbExecutor;
}): Promise<UnitProfileDto[]> {
  const db = options?.db ?? getDb();
  const baseQuery = db
    .select({
      unitId: unit.id,
      slug: unit.slug,
      name: unit.name,
      shortName: unit.shortName,
      active: unit.active,
      legalName: unitProfile.legalName,
      cnpj: unitProfile.cnpj,
      addressLine: unitProfile.addressLine,
      neighborhood: unitProfile.neighborhood,
      city: unitProfile.city,
      state: unitProfile.state,
      cep: unitProfile.cep,
      lat: unitProfile.lat,
      lng: unitProfile.lng,
      phone: unitProfile.phone,
      whatsapp: unitProfile.whatsapp,
      email: unitProfile.email,
      pickupEnabled: unitProfile.pickupEnabled,
      deliveryEnabled: unitProfile.deliveryEnabled,
      temporarilyClosed: unitProfile.temporarilyClosed,
      notes: unitProfile.notes,
      updatedAt: unitProfile.updatedAt,
    })
    .from(unit)
    .leftJoin(unitProfile, eq(unitProfile.unitId, unit.id));

  const rows =
    options?.unitIds && options.unitIds.length > 0
      ? await baseQuery
          .where(inArray(unit.id, [...options.unitIds]))
          .orderBy(asc(unit.name))
      : await baseQuery.orderBy(asc(unit.name));

  return rows.map((row) => ({
    unitId: row.unitId,
    slug: row.slug,
    name: row.name,
    shortName: row.shortName,
    active: row.active,
    legalName: row.legalName ?? null,
    cnpj: row.cnpj ?? null,
    addressLine: row.addressLine ?? "",
    neighborhood: row.neighborhood ?? "",
    city: row.city ?? "Tubarão",
    state: row.state ?? "SC",
    cep: row.cep ?? "",
    lat: row.lat !== null && row.lat !== undefined ? Number(row.lat) : null,
    lng: row.lng !== null && row.lng !== undefined ? Number(row.lng) : null,
    phone: row.phone ?? "",
    whatsapp: row.whatsapp ?? "",
    email: row.email ?? null,
    pickupEnabled: row.pickupEnabled ?? true,
    deliveryEnabled: row.deliveryEnabled ?? false,
    temporarilyClosed: row.temporarilyClosed ?? false,
    notes: row.notes ?? null,
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
  }));
}

export async function getUnitProfile(
  unitId: string,
  options?: { db?: DbExecutor },
): Promise<UnitProfileDto | null> {
  const list = await listUnitProfiles({ unitIds: [unitId], db: options?.db });
  return list[0] ?? null;
}

export async function getUnitHours(
  unitId: string,
  options?: { db?: DbExecutor },
): Promise<UnitHourIntervalDto[]> {
  const db = options?.db ?? getDb();
  const rows = await db
    .select()
    .from(unitHours)
    .where(eq(unitHours.unitId, unitId))
    .orderBy(asc(unitHours.weekday), asc(unitHours.opens));

  return rows.map((row) => ({
    id: row.id,
    unitId: row.unitId,
    weekday: row.weekday,
    opens: normalizeTimeHHMM(row.opens),
    closes: normalizeTimeHHMM(row.closes),
  }));
}

export async function listUnitClosures(options?: {
  unitId?: string | null;
  includeGlobal?: boolean;
  db?: DbExecutor;
}): Promise<UnitClosureDto[]> {
  const db = options?.db ?? getDb();

  let rows;
  if (options?.unitId) {
    const condition = options.includeGlobal
      ? or(eq(unitClosure.unitId, options.unitId), isNull(unitClosure.unitId))
      : eq(unitClosure.unitId, options.unitId);
    rows = await db
      .select()
      .from(unitClosure)
      .where(condition)
      .orderBy(asc(unitClosure.date));
  } else {
    rows = await db.select().from(unitClosure).orderBy(asc(unitClosure.date));
  }

  return rows.map((row) => ({
    id: row.id,
    unitId: row.unitId,
    date: row.date,
    opens: row.opens ? normalizeTimeHHMM(row.opens) : null,
    closes: row.closes ? normalizeTimeHHMM(row.closes) : null,
    reason: row.reason,
  }));
}
