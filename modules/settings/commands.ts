import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { validateNoOverlappingHours } from "@/lib/business-hours";
import { invalidateTags } from "@/lib/cache-tags";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import { unit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { getEnv } from "@/lib/env";
import type {
  LegalDocumentKey,
  LegalDocumentMeta,
} from "@/lib/legal-documents";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import {
  createUnitClosureInputSchema,
  deleteUnitClosureInputSchema,
  replaceUnitHoursInputSchema,
  toggleUnitTemporarilyClosedInputSchema,
  updateUnitProfileInputSchema,
  type CheckoutReadinessProbes,
  type CreateUnitClosureInput,
  type ReplaceUnitHoursInput,
  type SettingError,
  type SettingRecordDto,
  type StoreReadinessProbes,
  type ToggleUnitTemporarilyClosedInput,
  type UnitClosureDto,
  type UnitHourIntervalDto,
  type UnitProfileDto,
  type UpdateUnitProfileInput,
} from "./dto";
import {
  evaluateStoreReadiness,
  evaluateUnitCheckoutReadiness,
  getUnitHours,
  getUnitProfile,
  settingCacheTags,
} from "./queries";
import {
  getSettingDefinition,
  isSettingKey,
  type SettingKey,
  type SettingScope,
  type SettingValue,
} from "./registry";
import {
  appSetting,
  GLOBAL_SCOPE_ID,
  unitClosure,
  unitHours,
  unitProfile,
} from "./schema";

export interface SetSettingOptions {
  unitId?: string;
  expectedVersion?: number;
  db?: DbExecutor;
  /** Internal flag used by `setSettingsBatch` so cache tags are invalidated only after the outer transaction commits. */
  skipCacheInvalidation?: boolean;
  /** Cross-module probes injected by app composition when toggling `store.enabled` to true (F2-08). */
  readinessProbes?: Partial<StoreReadinessProbes>;
  /** Cross-module probes injected by app composition when toggling `checkout.enabled` to true (F3a-04). */
  checkoutReadinessProbes?: Partial<CheckoutReadinessProbes>;
  /** Optional override for legal document metadata (used in tests). */
  legalDocuments?: Record<LegalDocumentKey, LegalDocumentMeta>;
}

/**
 * Official mutation entry point for `app_setting` (ADR-005, AGENTS.md Invariant 4).
 * Enforces registry lookup, RBAC, Zod validation, optimistic locking, and audit logging.
 */
export async function setSetting<K extends SettingKey>(
  actor: Actor,
  key: K,
  value: SettingValue<K>,
  options?: SetSettingOptions,
): Promise<Result<SettingRecordDto<SettingValue<K>>, SettingError>>;
export async function setSetting(
  actor: Actor,
  key: string,
  value: unknown,
  options?: SetSettingOptions,
): Promise<Result<SettingRecordDto<unknown>, SettingError>>;
export async function setSetting(
  actor: Actor,
  key: string,
  value: unknown,
  options?: SetSettingOptions,
): Promise<Result<SettingRecordDto<unknown>, SettingError>> {
  if (!isSettingKey(key)) {
    return err({
      code: "UNKNOWN_KEY",
      message: `Configuração desconhecida: "${key}".`,
    });
  }

  const def = getSettingDefinition(key);

  let targetScope: SettingScope;
  let targetScopeId: string;

  if (def.scope === "global") {
    if (options?.unitId) {
      return err({
        code: "INVALID_SCOPE",
        message: `A configuração "${key}" é global e não aceita unitId.`,
      });
    }
    targetScope = "global";
    targetScopeId = GLOBAL_SCOPE_ID;
  } else {
    if (options?.unitId) {
      targetScope = "unit";
      targetScopeId = options.unitId;
    } else if (def.fallbackToGlobal) {
      targetScope = "global";
      targetScopeId = GLOBAL_SCOPE_ID;
    } else {
      return err({
        code: "INVALID_SCOPE",
        message: `A configuração "${key}" exige unitId.`,
      });
    }
  }

  const authz = authorize(
    actor,
    def.action,
    targetScope === "unit" ? { unitId: targetScopeId } : undefined,
  );
  if (isErr(authz)) {
    return err({
      code: authz.error.code,
      message: authz.error.message,
    });
  }

  const parsed = def.schema.safeParse(value);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Valor inválido.",
    });
  }

  // F3b-01: Never allow selecting the `fake` payment provider in production
  if (
    (key === "payments.pix.provider" || key === "payments.card.provider") &&
    parsed.data === "fake" &&
    getEnv().NODE_ENV === "production"
  ) {
    return err({
      code: "VALIDATION_ERROR",
      message: "O provedor de testes (fake) não pode ser selecionado em produção.",
    });
  }

  const db = options?.db ?? getDb();

  // F2-08: Readiness guard prevents enabling `store.enabled` unless all required checks pass
  if (key === "store.enabled" && parsed.data === true) {
    const readiness = await evaluateStoreReadiness({
      db,
      probes: options?.readinessProbes,
      legalDocuments: options?.legalDocuments,
    });
    if (!readiness.ready) {
      return err({
        code: "VALIDATION_ERROR",
        message: `Não é possível ligar a loja online. Pendências: ${readiness.missingLabels.join(" | ")}`,
      });
    }
  }

  // F3a-04: Unit checkout readiness guard (complete profile/hours + >= 1 stock review)
  if (
    key === "checkout.enabled" &&
    parsed.data === true &&
    targetScope === "unit" &&
    options?.checkoutReadinessProbes
  ) {
    const checkoutReadiness = await evaluateUnitCheckoutReadiness(
      targetScopeId,
      {
        db,
        probes: options.checkoutReadinessProbes,
      },
    );
    if (!checkoutReadiness.ready) {
      return err({
        code: "VALIDATION_ERROR",
        message: `Não é possível ativar o checkout nesta unidade. Pendências: ${checkoutReadiness.missingLabels.join(" | ")}`,
      });
    }
  }

  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const txResult = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(appSetting)
      .where(
        and(
          eq(appSetting.key, key),
          eq(appSetting.scope, targetScope),
          eq(appSetting.scopeId, targetScopeId),
        ),
      )
      .for("update")
      .limit(1);

    let versionBefore: number;
    let versionAfter: number;
    let beforeValue: unknown;
    let updatedAt: Date;

    if (!existing) {
      if (
        options?.expectedVersion !== undefined &&
        options.expectedVersion !== 0
      ) {
        return err<SettingError>({
          code: "VERSION_CONFLICT",
          message:
            "Esta configuração foi alterada por outro usuário. Recarregue e tente novamente.",
        });
      }

      const [inserted] = await tx
        .insert(appSetting)
        .values({
          key,
          scope: targetScope,
          scopeId: targetScopeId,
          value: sql`${JSON.stringify(parsed.data)}::jsonb`,
          version: 1,
          updatedBy: actorId,
        })
        .returning();

      if (!inserted) {
        throw new Error(`Failed to insert app_setting "${key}"`);
      }

      versionBefore = 0;
      versionAfter = inserted.version;
      beforeValue = def.defaultValue;
      updatedAt = inserted.updatedAt;
    } else {
      if (
        options?.expectedVersion !== undefined &&
        existing.version !== options.expectedVersion
      ) {
        return err<SettingError>({
          code: "VERSION_CONFLICT",
          message:
            "Esta configuração foi alterada por outro usuário. Recarregue e tente novamente.",
        });
      }

      const [updated] = await tx
        .update(appSetting)
        .set({
          value: sql`${JSON.stringify(parsed.data)}::jsonb`,
          version: existing.version + 1,
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(appSetting.key, key),
            eq(appSetting.scope, targetScope),
            eq(appSetting.scopeId, targetScopeId),
            eq(appSetting.version, existing.version),
          ),
        )
        .returning();

      if (!updated) {
        return err<SettingError>({
          code: "VERSION_CONFLICT",
          message:
            "Esta configuração foi alterada por outro usuário. Recarregue e tente novamente.",
        });
      }

      versionBefore = existing.version;
      versionAfter = updated.version;
      beforeValue = existing.value;
      updatedAt = updated.updatedAt;
    }

    const auditPayload: Record<string, unknown> = def.pii
      ? {
          key,
          scope: targetScope,
          versionBefore,
          versionAfter,
          changed: true,
        }
      : def.sensitive
        ? {
            key,
            scope: targetScope,
            versionBefore,
            versionAfter,
            before: "[REDACTED]",
            after: "[REDACTED]",
          }
        : {
            key,
            scope: targetScope,
            versionBefore,
            versionAfter,
            before: beforeValue,
            after: parsed.data,
          };

    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "settings.update",
      entityType: "app_setting",
      entityId: `${key}:${targetScope}:${targetScopeId}`,
      unitId: targetScope === "unit" ? targetScopeId : null,
      payload: auditPayload,
    });

    return ok<SettingRecordDto<unknown>>({
      key,
      scope: targetScope,
      scopeId: targetScopeId,
      value: parsed.data,
      version: versionAfter,
      updatedBy: actorId,
      updatedAt: updatedAt.toISOString(),
      isDefault: false,
    });
  });

  if (isErr(txResult)) {
    return txResult;
  }

  if (!options?.skipCacheInvalidation) {
    invalidateTags(
      settingCacheTags(key, targetScope === "unit" ? targetScopeId : undefined),
    );
  }

  return txResult;
}

class SettingBatchAbortError extends Error {
  readonly settingError: SettingError;
  constructor(settingError: SettingError) {
    super(settingError.message);
    this.settingError = settingError;
  }
}

export interface SettingBatchEntry {
  readonly key: SettingKey;
  readonly value: unknown;
  readonly unitId?: string;
  readonly expectedVersion?: number;
}

const VERSION_CONFLICT_ERROR: SettingError = {
  code: "VERSION_CONFLICT",
  message:
    "Esta configuração foi alterada por outro usuário. Recarregue e tente novamente.",
};

interface ValidatedSettingWrite {
  readonly index: number;
  readonly key: SettingKey;
  readonly def: NonNullable<ReturnType<typeof getSettingDefinition>>;
  readonly targetScope: SettingScope;
  readonly targetScopeId: string;
  readonly parsedValue: unknown;
  readonly expectedVersion: number | undefined;
}

/**
 * Applies multiple `app_setting` updates in a single atomic transaction:
 * validates permissions, schemas, and ALL `expectedVersion` checks before any write,
 * writes all or none, records one `audit_log` row per key (respecting `pii`/`sensitive`),
 * and returns the same typed `SettingError` on version conflict or validation/auth failure.
 */
export async function setSettings(
  actor: Actor,
  entries: readonly SettingBatchEntry[],
  options?: { db?: AppDatabase },
): Promise<Result<SettingRecordDto<unknown>[], SettingError>> {
  if (entries.length === 0) {
    return ok([]);
  }

  // 1. Pre-validate all entries (registry, scope, RBAC, Zod, production fake guard) before touching DB
  const validated: ValidatedSettingWrite[] = [];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i]!;
    if (!isSettingKey(item.key)) {
      return err({
        code: "UNKNOWN_KEY",
        message: `Configuração desconhecida: "${String(item.key)}".`,
      });
    }

    const def = getSettingDefinition(item.key);
    let targetScope: SettingScope;
    let targetScopeId: string;

    if (def.scope === "global") {
      if (item.unitId) {
        return err({
          code: "INVALID_SCOPE",
          message: `A configuração "${item.key}" é global e não aceita unitId.`,
        });
      }
      targetScope = "global";
      targetScopeId = GLOBAL_SCOPE_ID;
    } else if (item.unitId) {
      targetScope = "unit";
      targetScopeId = item.unitId;
    } else if (def.fallbackToGlobal) {
      targetScope = "global";
      targetScopeId = GLOBAL_SCOPE_ID;
    } else {
      return err({
        code: "INVALID_SCOPE",
        message: `A configuração "${item.key}" exige unitId.`,
      });
    }

    const authz = authorize(
      actor,
      def.action,
      targetScope === "unit" ? { unitId: targetScopeId } : undefined,
    );
    if (isErr(authz)) {
      return err({
        code: authz.error.code,
        message: authz.error.message,
      });
    }

    const parsed = def.schema.safeParse(item.value);
    if (!parsed.success) {
      return err({
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Valor inválido.",
      });
    }

    if (
      (item.key === "payments.pix.provider" ||
        item.key === "payments.card.provider") &&
      parsed.data === "fake" &&
      getEnv().NODE_ENV === "production"
    ) {
      return err({
        code: "VALIDATION_ERROR",
        message:
          "O provedor de testes (fake) não pode ser selecionado em produção.",
      });
    }

    validated.push({
      index: i,
      key: item.key,
      def,
      targetScope,
      targetScopeId,
      parsedValue: parsed.data,
      expectedVersion: item.expectedVersion,
    });
  }

  const db = options?.db ?? getDb();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  // Deterministic lock order prevents deadlocks between concurrent batch writes
  const lockOrder = [...validated].sort((a, b) =>
    `${a.key}:${a.targetScope}:${a.targetScopeId}`.localeCompare(
      `${b.key}:${b.targetScope}:${b.targetScopeId}`,
    ),
  );

  try {
    const records = await db.transaction(async (tx) => {
      // 2. Lock and verify ALL expectedVersion constraints before performing any write
      const existingByIndex = new Map<
        number,
        typeof appSetting.$inferSelect | undefined
      >();

      for (const item of lockOrder) {
        const [existing] = await tx
          .select()
          .from(appSetting)
          .where(
            and(
              eq(appSetting.key, item.key),
              eq(appSetting.scope, item.targetScope),
              eq(appSetting.scopeId, item.targetScopeId),
            ),
          )
          .for("update")
          .limit(1);

        if (!existing) {
          if (
            item.expectedVersion !== undefined &&
            item.expectedVersion !== 0
          ) {
            throw new SettingBatchAbortError(VERSION_CONFLICT_ERROR);
          }
        } else if (
          item.expectedVersion !== undefined &&
          existing.version !== item.expectedVersion
        ) {
          throw new SettingBatchAbortError(VERSION_CONFLICT_ERROR);
        }

        existingByIndex.set(item.index, existing);
      }

      // 3. Apply all writes and record one audit_log row per key
      const saved: SettingRecordDto<unknown>[] = [];
      for (const item of validated) {
        const existing = existingByIndex.get(item.index);
        let versionBefore: number;
        let versionAfter: number;
        let beforeValue: unknown;
        let updatedAt: Date;

        if (!existing) {
          const [inserted] = await tx
            .insert(appSetting)
            .values({
              key: item.key,
              scope: item.targetScope,
              scopeId: item.targetScopeId,
              value: sql`${JSON.stringify(item.parsedValue)}::jsonb`,
              version: 1,
              updatedBy: actorId,
            })
            .onConflictDoNothing()
            .returning();

          if (!inserted) {
            throw new SettingBatchAbortError(VERSION_CONFLICT_ERROR);
          }

          versionBefore = 0;
          versionAfter = inserted.version;
          beforeValue = item.def.defaultValue;
          updatedAt = inserted.updatedAt;
        } else {
          const [updated] = await tx
            .update(appSetting)
            .set({
              value: sql`${JSON.stringify(item.parsedValue)}::jsonb`,
              version: existing.version + 1,
              updatedBy: actorId,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(appSetting.key, item.key),
                eq(appSetting.scope, item.targetScope),
                eq(appSetting.scopeId, item.targetScopeId),
                eq(appSetting.version, existing.version),
              ),
            )
            .returning();

          if (!updated) {
            throw new SettingBatchAbortError(VERSION_CONFLICT_ERROR);
          }

          versionBefore = existing.version;
          versionAfter = updated.version;
          beforeValue = existing.value;
          updatedAt = updated.updatedAt;
        }

        const auditPayload: Record<string, unknown> = item.def.pii
          ? {
              key: item.key,
              scope: item.targetScope,
              versionBefore,
              versionAfter,
              changed: true,
            }
          : item.def.sensitive
            ? {
                key: item.key,
                scope: item.targetScope,
                versionBefore,
                versionAfter,
                before: "[REDACTED]",
                after: "[REDACTED]",
              }
            : {
                key: item.key,
                scope: item.targetScope,
                versionBefore,
                versionAfter,
                before: beforeValue,
                after: item.parsedValue,
              };

        await recordAudit(tx, {
          actor: { id: actorId, role: actorRole },
          action: "settings.update",
          entityType: "app_setting",
          entityId: `${item.key}:${item.targetScope}:${item.targetScopeId}`,
          unitId: item.targetScope === "unit" ? item.targetScopeId : null,
          payload: auditPayload,
        });

        saved.push({
          key: item.key,
          scope: item.targetScope,
          scopeId: item.targetScopeId,
          value: item.parsedValue,
          version: versionAfter,
          updatedBy: actorId,
          updatedAt: updatedAt.toISOString(),
          isDefault: false,
        });
      }

      return saved;
    });

    const tags = new Set<string>();
    for (const item of validated) {
      for (const tag of settingCacheTags(
        item.key,
        item.targetScope === "unit" ? item.targetScopeId : undefined,
      )) {
        tags.add(tag);
      }
    }
    if (tags.size > 0) {
      invalidateTags([...tags]);
    }

    return ok(records);
  } catch (error) {
    if (error instanceof SettingBatchAbortError) {
      return err(error.settingError);
    }
    throw error;
  }
}

/**
 * Alias for `setSettings` retained for backwards compatibility with existing callers.
 */
export async function setSettingsBatch(
  actor: Actor,
  entries: readonly SettingBatchEntry[],
  options?: { db?: AppDatabase },
): Promise<Result<SettingRecordDto<unknown>[], SettingError>> {
  return setSettings(actor, entries, options);
}

export async function updateUnitProfile(
  actor: Actor,
  rawInput: UpdateUnitProfileInput,
  deps?: { db?: AppDatabase },
): Promise<Result<UnitProfileDto, SettingError>> {
  const parsed = updateUnitProfileInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados da unidade inválidos.",
    });
  }

  const input = parsed.data;
  const authz = authorize(actor, "settings.units_manage", {
    unitId: input.unitId,
  });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const txResult = await db.transaction(async (tx) => {
    const [u] = await tx
      .select({ id: unit.id })
      .from(unit)
      .where(eq(unit.id, input.unitId))
      .limit(1);

    if (!u) {
      return err<SettingError>({
        code: "NOT_FOUND",
        message: "Unidade não encontrada.",
      });
    }

    await tx
      .insert(unitProfile)
      .values({
        unitId: input.unitId,
        legalName: input.legalName ?? null,
        cnpj: input.cnpj ?? null,
        addressLine: input.addressLine,
        neighborhood: input.neighborhood,
        city: input.city,
        state: input.state,
        cep: input.cep,
        lat: input.lat !== undefined && input.lat !== null ? input.lat.toFixed(6) : null,
        lng: input.lng !== undefined && input.lng !== null ? input.lng.toFixed(6) : null,
        phone: input.phone,
        whatsapp: input.whatsapp,
        email: input.email ?? null,
        pickupEnabled: input.pickupEnabled,
        deliveryEnabled: input.deliveryEnabled,
        notes: input.notes ?? null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: unitProfile.unitId,
        set: {
          legalName: input.legalName ?? null,
          cnpj: input.cnpj ?? null,
          addressLine: input.addressLine,
          neighborhood: input.neighborhood,
          city: input.city,
          state: input.state,
          cep: input.cep,
          lat: input.lat !== undefined && input.lat !== null ? input.lat.toFixed(6) : null,
          lng: input.lng !== undefined && input.lng !== null ? input.lng.toFixed(6) : null,
          phone: input.phone,
          whatsapp: input.whatsapp,
          email: input.email ?? null,
          pickupEnabled: input.pickupEnabled,
          deliveryEnabled: input.deliveryEnabled,
          notes: input.notes ?? null,
          updatedAt: new Date(),
        },
      });

    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "settings.unit_profile_update",
      entityType: "unit_profile",
      entityId: input.unitId,
      unitId: input.unitId,
      payload: {
        unitId: input.unitId,
        pickupEnabled: input.pickupEnabled,
        deliveryEnabled: input.deliveryEnabled,
        updated: true,
      },
    });

    const profile = await getUnitProfile(input.unitId, { db: tx });
    if (!profile) {
      return err<SettingError>({
        code: "NOT_FOUND",
        message: "Unidade não encontrada.",
      });
    }
    return ok(profile);
  });

  if (isErr(txResult)) {
    return txResult;
  }

  invalidateTags(["settings", `settings:unit:${input.unitId}`]);
  return txResult;
}

export async function replaceUnitHours(
  actor: Actor,
  rawInput: ReplaceUnitHoursInput,
  deps?: { db?: AppDatabase },
): Promise<Result<UnitHourIntervalDto[], SettingError>> {
  const parsed = replaceUnitHoursInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Horários inválidos.",
    });
  }

  const input = parsed.data;
  const authz = authorize(actor, "settings.units_manage", {
    unitId: input.unitId,
  });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const overlapCheck = validateNoOverlappingHours(input.intervals);
  if (!overlapCheck.valid) {
    return err({
      code: "VALIDATION_ERROR",
      message: overlapCheck.error ?? "Faixas de horário sobrepostas.",
    });
  }

  const db = deps?.db ?? getDb();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const txResult = await db.transaction(async (tx) => {
    const [u] = await tx
      .select({ id: unit.id })
      .from(unit)
      .where(eq(unit.id, input.unitId))
      .limit(1);

    if (!u) {
      return err<SettingError>({
        code: "NOT_FOUND",
        message: "Unidade não encontrada.",
      });
    }

    await tx.delete(unitHours).where(eq(unitHours.unitId, input.unitId));

    if (input.intervals.length > 0) {
      await tx.insert(unitHours).values(
        input.intervals.map((slot) => ({
          unitId: input.unitId,
          weekday: slot.weekday,
          opens: slot.opens,
          closes: slot.closes,
        })),
      );
    }

    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "settings.unit_hours_update",
      entityType: "unit_hours",
      entityId: input.unitId,
      unitId: input.unitId,
      payload: {
        unitId: input.unitId,
        intervalCount: input.intervals.length,
      },
    });

    const updated = await getUnitHours(input.unitId, { db: tx });
    return ok(updated);
  });

  if (isErr(txResult)) {
    return txResult;
  }

  invalidateTags(["settings", `settings:unit:${input.unitId}`]);
  return txResult;
}

export async function createUnitClosure(
  actor: Actor,
  rawInput: CreateUnitClosureInput,
  deps?: { db?: AppDatabase },
): Promise<Result<UnitClosureDto, SettingError>> {
  const parsed = createUnitClosureInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Exceção de feriado inválida.",
    });
  }

  const input = parsed.data;
  const authz = authorize(
    actor,
    "settings.units_manage",
    input.unitId ? { unitId: input.unitId } : undefined,
  );
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(unitClosure)
      .values({
        unitId: input.unitId,
        date: input.date,
        opens: input.opens,
        closes: input.closes,
        reason: input.reason,
      })
      .returning();

    if (!row) {
      throw new Error("Failed to insert unit_closure");
    }

    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "settings.unit_closure_create",
      entityType: "unit_closure",
      entityId: row.id,
      unitId: input.unitId,
      payload: {
        date: input.date,
        closedAllDay: input.opens === null,
      },
    });

    return {
      id: row.id,
      unitId: row.unitId,
      date: row.date,
      opens: input.opens,
      closes: input.closes,
      reason: row.reason,
    } satisfies UnitClosureDto;
  });

  invalidateTags(
    input.unitId ? ["settings", `settings:unit:${input.unitId}`] : ["settings"],
  );
  return ok(created);
}

export async function deleteUnitClosure(
  actor: Actor,
  rawInput: { closureId: string },
  deps?: { db?: AppDatabase },
): Promise<Result<{ deletedId: string }, SettingError>> {
  const parsed = deleteUnitClosureInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Identificador inválido.",
    });
  }

  const db = deps?.db ?? getDb();
  const [existing] = await db
    .select()
    .from(unitClosure)
    .where(eq(unitClosure.id, parsed.data.closureId))
    .limit(1);

  if (!existing) {
    return err({
      code: "NOT_FOUND",
      message: "Exceção não encontrada.",
    });
  }

  const authz = authorize(
    actor,
    "settings.units_manage",
    existing.unitId ? { unitId: existing.unitId } : undefined,
  );
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  await db.transaction(async (tx) => {
    await tx.delete(unitClosure).where(eq(unitClosure.id, existing.id));
    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "settings.unit_closure_delete",
      entityType: "unit_closure",
      entityId: existing.id,
      unitId: existing.unitId,
      payload: {
        date: existing.date,
      },
    });
  });

  invalidateTags(
    existing.unitId
      ? ["settings", `settings:unit:${existing.unitId}`]
      : ["settings"],
  );
  return ok({ deletedId: existing.id });
}

export async function toggleUnitTemporarilyClosed(
  actor: Actor,
  rawInput: ToggleUnitTemporarilyClosedInput,
  deps?: { db?: AppDatabase },
): Promise<Result<{ unitId: string; temporarilyClosed: boolean }, SettingError>> {
  const parsed = toggleUnitTemporarilyClosedInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Dados inválidos.",
    });
  }

  const input = parsed.data;
  const authz = authorize(actor, "settings.unit_kill_switch", {
    unitId: input.unitId,
  });
  if (isErr(authz)) {
    return err({ code: authz.error.code, message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const actorId = actor.realm === "staff" ? actor.id : null;
  const actorRole = actor.realm === "staff" ? actor.role : actor.realm;

  const txResult = await db.transaction(async (tx) => {
    const [existingProfile] = await tx
      .select({ temporarilyClosed: unitProfile.temporarilyClosed })
      .from(unitProfile)
      .where(eq(unitProfile.unitId, input.unitId))
      .for("update")
      .limit(1);

    if (!existingProfile) {
      return err<SettingError>({
        code: "NOT_FOUND",
        message: "Perfil da unidade não encontrado.",
      });
    }

    await tx
      .update(unitProfile)
      .set({
        temporarilyClosed: input.temporarilyClosed,
        updatedAt: new Date(),
      })
      .where(eq(unitProfile.unitId, input.unitId));

    const [existingSetting] = await tx
      .select()
      .from(appSetting)
      .where(
        and(
          eq(appSetting.key, "unit.temporarilyClosed"),
          eq(appSetting.scope, "unit"),
          eq(appSetting.scopeId, input.unitId),
        ),
      )
      .for("update")
      .limit(1);

    if (!existingSetting) {
      await tx.insert(appSetting).values({
        key: "unit.temporarilyClosed",
        scope: "unit",
        scopeId: input.unitId,
        value: input.temporarilyClosed,
        version: 1,
        updatedBy: actorId,
      });
    } else {
      await tx
        .update(appSetting)
        .set({
          value: input.temporarilyClosed,
          version: existingSetting.version + 1,
          updatedBy: actorId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(appSetting.key, "unit.temporarilyClosed"),
            eq(appSetting.scope, "unit"),
            eq(appSetting.scopeId, input.unitId),
          ),
        );
    }

    await recordAudit(tx, {
      actor: { id: actorId, role: actorRole },
      action: "settings.unit_kill_switch",
      entityType: "unit_profile",
      entityId: input.unitId,
      unitId: input.unitId,
      payload: {
        unitId: input.unitId,
        before: existingProfile.temporarilyClosed,
        after: input.temporarilyClosed,
        hasReason: Boolean(input.reason && input.reason.length > 0),
      },
    });

    return ok({
      unitId: input.unitId,
      temporarilyClosed: input.temporarilyClosed,
    });
  });

  if (isErr(txResult)) {
    return txResult;
  }

  invalidateTags(settingCacheTags("unit.temporarilyClosed", input.unitId));
  return txResult;
}
