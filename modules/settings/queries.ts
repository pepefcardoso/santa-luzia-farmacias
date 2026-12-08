import "server-only";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { normalizeTimeHHMM } from "@/lib/business-hours";
import { getDb } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import type {
  PublicStoreLegalInfoDto,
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

function decodeJsonbTextValue(rawText: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    return rawText;
  }
}

async function querySettingWithMetaUncached<K extends SettingKey>(
  key: K,
  unitId: string | undefined,
  db: DbExecutor,
): Promise<SettingRecordDto<SettingValue<K>>> {
  const def = getSettingDefinition(key);
  const selectCols = {
    valueText: sql<string>`${appSetting.value}::text`,
    version: appSetting.version,
    updatedBy: appSetting.updatedBy,
    updatedAt: appSetting.updatedAt,
  };

  if (def.scope === "unit" && unitId) {
    const [unitRow] = await db
      .select(selectCols)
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
      const parsed = def.schema.safeParse(
        decodeJsonbTextValue(unitRow.valueText),
      );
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
        .select(selectCols)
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
        const parsed = def.schema.safeParse(
          decodeJsonbTextValue(globalRow.valueText),
        );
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
    .select(selectCols)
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
    const parsed = def.schema.safeParse(
      decodeJsonbTextValue(globalRow.valueText),
    );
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

export interface PublicStoreUnitDto {
  id: string;
  slug: string;
  name: string;
  shortName: string;
  temporarilyClosed: boolean;
  checkoutEnabled: boolean;
}

/**
 * Returns active units for public storefront display (cached 60s with `settings` tag, F2-07 AC-18).
 */
export async function listPublicStoreUnits(options?: {
  db?: DbExecutor;
}): Promise<PublicStoreUnitDto[]> {
  const query = async (): Promise<PublicStoreUnitDto[]> => {
    const db = options?.db ?? getDb();
    const rows = await db
      .select({
        id: unit.id,
        slug: unit.slug,
        name: unit.name,
        shortName: unit.shortName,
        temporarilyClosed: unitProfile.temporarilyClosed,
      })
      .from(unit)
      .leftJoin(unitProfile, eq(unitProfile.unitId, unit.id))
      .where(eq(unit.active, true))
      .orderBy(asc(unit.name));

    return Promise.all(
      rows.map(async (r) => {
        const checkoutEnabled = await getSetting("checkout.enabled", {
          unitId: r.id,
          db,
          fresh: true,
        });
        return {
          id: r.id,
          slug: r.slug,
          name: r.name,
          shortName: r.shortName,
          temporarilyClosed: r.temporarilyClosed ?? false,
          checkoutEnabled,
        };
      }),
    );
  };

  if (options?.db) {
    return query();
  }

  try {
    const cached = unstable_cache(query, ["public_store_units"], {
      tags: ["settings"],
      revalidate: 60,
    });
    return await cached();
  } catch {
    return query();
  }
}

export const EMPTY_PUBLIC_STORE_LEGAL_INFO: PublicStoreLegalInfoDto = {
  legalName: null,
  cnpj: null,
  afe: null,
  sanitaryLicense: null,
  rtName: null,
  rtCrf: null,
  dpoEmail: null,
  termsVersion: "1.0",
  privacyVersion: "1.0",
  returnsVersion: "1.0",
  units: [],
};

/**
 * Returns public legal settings and active unit profiles for legal pages and storefront footer.
 * Uses ISR cache tags (`settings`) with no `cookies()`/`headers()` (F2-08 AC-3).
 * Gracefully falls back to empty defaults when DB is unavailable (e.g. build without DATABASE_URL).
 */
export async function getPublicStoreLegalInfo(options?: {
  db?: DbExecutor;
  fresh?: boolean;
}): Promise<PublicStoreLegalInfoDto> {
  const query = async (): Promise<PublicStoreLegalInfoDto> => {
    const db = options?.db ?? getDb();
    const [
      legalName,
      cnpj,
      afe,
      sanitaryLicense,
      rtName,
      rtCrf,
      dpoEmail,
      termsVersion,
      privacyVersion,
      returnsVersion,
      profiles,
    ] = await Promise.all([
      getSetting("store.legal.legalName", { db, fresh: true }),
      getSetting("store.legal.cnpj", { db, fresh: true }),
      getSetting("store.legal.afe", { db, fresh: true }),
      getSetting("store.legal.sanitaryLicense", { db, fresh: true }),
      getSetting("store.legal.rtName", { db, fresh: true }),
      getSetting("store.legal.rtCrf", { db, fresh: true }),
      getSetting("store.legal.dpoEmail", { db, fresh: true }),
      getSetting("legal.termsVersion", { db, fresh: true }),
      getSetting("legal.privacyVersion", { db, fresh: true }),
      getSetting("legal.returnsVersion", { db, fresh: true }),
      listUnitProfiles({ db }),
    ]);

    return {
      legalName,
      cnpj,
      afe,
      sanitaryLicense,
      rtName,
      rtCrf,
      dpoEmail,
      termsVersion,
      privacyVersion,
      returnsVersion,
      units: profiles
        .filter((p) => p.active)
        .map((p) => ({
          id: p.unitId,
          slug: p.slug,
          name: p.name,
          shortName: p.shortName,
          addressLine: p.addressLine,
          neighborhood: p.neighborhood,
          city: p.city,
          state: p.state,
          cep: p.cep,
          phone: p.phone,
          whatsapp: p.whatsapp,
          email: p.email,
        })),
    };
  };

  if (options?.db || options?.fresh) {
    try {
      return await query();
    } catch {
      return EMPTY_PUBLIC_STORE_LEGAL_INFO;
    }
  }

  try {
    const cached = unstable_cache(query, ["public_store_legal_info"], {
      tags: ["settings"],
      revalidate: 60,
    });
    return await cached();
  } catch {
    try {
      return await query();
    } catch {
      return EMPTY_PUBLIC_STORE_LEGAL_INFO;
    }
  }
}

/**
 * Checks whether at least one active unit has a complete profile (address, phone/WhatsApp)
 * and at least one configured business hour interval (F2-08 readiness item 3).
 */
export async function hasCompleteUnitProfileAndHours(options?: {
  db?: DbExecutor;
}): Promise<boolean> {
  const db = options?.db ?? getDb();
  const profiles = await listUnitProfiles({ db });
  const completeUnits = profiles.filter(
    (p) =>
      p.active &&
      p.addressLine.trim().length > 0 &&
      p.neighborhood.trim().length > 0 &&
      p.city.trim().length > 0 &&
      p.state.trim().length > 0 &&
      p.cep.trim().length > 0 &&
      (p.phone.trim().length > 0 || p.whatsapp.trim().length > 0),
  );

  if (completeUnits.length === 0) {
    return false;
  }

  const unitIds = completeUnits.map((u) => u.unitId);
  const hourRows = await db
    .select({ unitId: unitHours.unitId })
    .from(unitHours)
    .where(inArray(unitHours.unitId, unitIds))
    .limit(1);

  return hourRows.length > 0;
}

/**
 * Checks whether a specific active unit has a complete profile (address, phone/WhatsApp)
 * and at least one configured business hour interval (F3a-04 `checkout.enabled` readiness guard).
 */
export async function isUnitProfileAndHoursComplete(
  unitId: string,
  options?: { db?: DbExecutor },
): Promise<boolean> {
  const db = options?.db ?? getDb();
  const profile = await getUnitProfile(unitId, { db });
  if (
    !profile ||
    !profile.active ||
    profile.addressLine.trim().length === 0 ||
    profile.neighborhood.trim().length === 0 ||
    profile.city.trim().length === 0 ||
    profile.state.trim().length === 0 ||
    profile.cep.trim().length === 0 ||
    (profile.phone.trim().length === 0 && profile.whatsapp.trim().length === 0)
  ) {
    return false;
  }

  const hourRows = await db
    .select({ id: unitHours.id })
    .from(unitHours)
    .where(eq(unitHours.unitId, unitId))
    .limit(1);

  return hourRows.length > 0;
}

export {
  evaluateStoreReadiness,
  evaluateUnitCheckoutReadiness,
  type EvaluateCheckoutReadinessOptions,
  type EvaluateReadinessOptions,
} from "./readiness";
