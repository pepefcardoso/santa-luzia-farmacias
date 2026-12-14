import "server-only";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Logger } from "pino";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import { domainEvent } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { isErr } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import { expireReservations } from "@/modules/inventory/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import {
  enqueueOrderEmail,
  enqueueOrderPush,
} from "@/modules/notifications/commands";
import {
  getSetting,
  getUnitHours,
  listUnitClosures,
} from "@/modules/settings/queries";
import { cancelOrder, expireOrder } from "./commands";
import type { OrderStatus } from "./dto";
import { emitOrderEvent } from "./events";
import {
  evaluateBusinessMinutesThreshold,
  evaluateUnconfirmedOrderAlertTier,
  isOrderPaidForLifecycle,
  isPickupHoldExpired,
} from "./lifecycle-helpers";
import { SYSTEM_ACTOR } from "./policies";
import { order, orderAccessToken } from "./schema";

const DEFAULT_BATCH_SIZE = 50;
const ACCESS_TOKEN_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const CPF_PURGE_ELIGIBLE_STATUSES: readonly OrderStatus[] = [
  "COMPLETED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
  "REFUNDED",
];

export interface LifecycleJobDeps {
  db?: AppDatabase;
  clock?: Clock;
  jobQueue?: JobQueue;
  batchSize?: number;
  logger?: Logger;
  /** Optional hook for deterministic fault-injection in AC-6 tests. */
  beforeProcessOrder?: (orderId: string) => Promise<void> | void;
}

interface UnitHoursCacheEntry {
  hours: Awaited<ReturnType<typeof getUnitHours>>;
  closures: Awaited<ReturnType<typeof listUnitClosures>>;
}

async function getCachedUnitHours(
  cache: Map<string, UnitHoursCacheEntry>,
  unitId: string,
  db: DbExecutor,
): Promise<UnitHoursCacheEntry> {
  const existing = cache.get(unitId);
  if (existing) return existing;
  const [hours, closures] = await Promise.all([
    getUnitHours(unitId, { db }),
    listUnitClosures({ unitId, includeGlobal: true, db }),
  ]);
  const entry = { hours, closures };
  cache.set(unitId, entry);
  return entry;
}

function errorCodeOf(error: unknown): string {
  if (error instanceof Error && error.name) {
    return error.name.slice(0, 64);
  }
  return "UNKNOWN_ERROR";
}

export interface ExpirePendingResult {
  scanned: number;
  expired: number;
  skipped: number;
  failed: number;
}

/**
 * `orders.expire_pending` (every 1m): expires `PENDING_CONFIRMATION` orders whose
 * elapsed business minutes reach `orders.pendingExpiryHours * 60` (F3a-06 AC-1, AC-6, AC-7).
 */
export async function runExpirePendingOrdersJob(
  deps?: LifecycleJobDeps,
): Promise<ExpirePendingResult> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const batchSize = deps?.batchSize ?? DEFAULT_BATCH_SIZE;
  const log = deps?.logger ?? defaultLogger;

  const pendingExpiryHours = await getSetting("orders.pendingExpiryHours", {
    fresh: true,
    db,
  });
  const limitMinutes = pendingExpiryHours * 60;
  const hoursCache = new Map<string, UnitHoursCacheEntry>();

  let scanned = 0;
  let expired = 0;
  let skipped = 0;
  let failed = 0;
  let cursor: { createdAt: Date; id: string } | null = null;

  while (true) {
    const whereClause: SQL | undefined = cursor
      ? and(
          eq(order.status, "PENDING_CONFIRMATION"),
          or(
            gt(order.createdAt, cursor.createdAt),
            and(eq(order.createdAt, cursor.createdAt), gt(order.id, cursor.id)),
          ),
        )
      : eq(order.status, "PENDING_CONFIRMATION");

    const rows: Array<{ id: string; unitId: string; createdAt: Date }> = await db
      .select({
        id: order.id,
        unitId: order.unitId,
        createdAt: order.createdAt,
      })
      .from(order)
      .where(whereClause)
      .orderBy(asc(order.createdAt), asc(order.id))
      .limit(batchSize);

    if (rows.length === 0) break;

    for (const row of rows) {
      scanned += 1;
      try {
        const unitCtx = await getCachedUnitHours(hoursCache, row.unitId, db);
        const { exceeded } = evaluateBusinessMinutesThreshold(
          unitCtx.hours,
          unitCtx.closures,
          row.createdAt,
          now,
          limitMinutes,
        );
        if (!exceeded) {
          continue;
        }

        await deps?.beforeProcessOrder?.(row.id);

        const res = await expireOrder(SYSTEM_ACTOR, row.id, {
          db,
          clock,
          jobQueue: deps?.jobQueue,
          expectedStatus: "PENDING_CONFIRMATION",
        });

        if (isErr(res)) {
          if (res.error.code === "StaleTransition") {
            skipped += 1;
          } else {
            failed += 1;
            log.error(
              {
                jobName: "orders.expire_pending",
                orderId: row.id,
                unitId: row.unitId,
                errorCode: res.error.code,
              },
              "Failed to expire pending order",
            );
          }
        } else {
          expired += 1;
        }
      } catch (error) {
        failed += 1;
        log.error(
          {
            jobName: "orders.expire_pending",
            orderId: row.id,
            unitId: row.unitId,
            errorCode: errorCodeOf(error),
          },
          "Unhandled error expiring pending order; continuing batch",
        );
      }
    }

    const last = rows[rows.length - 1]!;
    cursor = { createdAt: last.createdAt, id: last.id };
    if (rows.length < batchSize) break;
  }

  return { scanned, expired, skipped, failed };
}

export interface ExpireReservationsJobResult {
  scanned: number;
  expired: number;
  skipped: number;
  failed: number;
  safetyNetReleased: number;
}

/**
 * `orders.expire_reservations` (every 1m): expires `AWAITING_PAYMENT` and
 * `CONFIRMED_PAY_AT_STORE` orders whose `expires_at <= now`, releasing reservations
 * and enqueuing `order.reservation_expired`, plus runs `inventory.expireReservations`
 * as a safety net (F3a-06 AC-2, AC-6, AC-7).
 */
export async function runExpireReservationsJob(
  deps?: LifecycleJobDeps,
): Promise<ExpireReservationsJobResult> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const batchSize = deps?.batchSize ?? DEFAULT_BATCH_SIZE;
  const log = deps?.logger ?? defaultLogger;

  let scanned = 0;
  let expired = 0;
  let skipped = 0;
  let failed = 0;
  let cursor: { expiresAt: Date; id: string } | null = null;

  while (true) {
    const baseCondition = and(
      inArray(order.status, ["AWAITING_PAYMENT", "CONFIRMED_PAY_AT_STORE"]),
      isNotNull(order.expiresAt),
      lte(order.expiresAt, now),
    );
    const whereClause: SQL | undefined = cursor
      ? and(
          baseCondition,
          or(
            gt(order.expiresAt, cursor.expiresAt),
            and(eq(order.expiresAt, cursor.expiresAt), gt(order.id, cursor.id)),
          ),
        )
      : baseCondition;

    const rows: Array<{
      id: string;
      unitId: string;
      status: OrderStatus;
      expiresAt: Date | null;
    }> = await db
      .select({
        id: order.id,
        unitId: order.unitId,
        status: order.status,
        expiresAt: order.expiresAt,
      })
      .from(order)
      .where(whereClause)
      .orderBy(asc(order.expiresAt), asc(order.id))
      .limit(batchSize);

    if (rows.length === 0) break;

    for (const row of rows) {
      scanned += 1;
      try {
        await deps?.beforeProcessOrder?.(row.id);

        const res = await expireOrder(SYSTEM_ACTOR, row.id, {
          db,
          clock,
          jobQueue: deps?.jobQueue,
          expectedStatus: row.status,
        });

        if (isErr(res)) {
          if (res.error.code === "StaleTransition") {
            skipped += 1;
          } else {
            failed += 1;
            log.error(
              {
                jobName: "orders.expire_reservations",
                orderId: row.id,
                unitId: row.unitId,
                errorCode: res.error.code,
              },
              "Failed to expire order reservation",
            );
          }
        } else {
          expired += 1;
        }
      } catch (error) {
        failed += 1;
        log.error(
          {
            jobName: "orders.expire_reservations",
            orderId: row.id,
            unitId: row.unitId,
            errorCode: errorCodeOf(error),
          },
          "Unhandled error expiring order reservation; continuing batch",
        );
      }
    }

    const last = rows[rows.length - 1]!;
    cursor = { expiresAt: last.expiresAt!, id: last.id };
    if (rows.length < batchSize) break;
  }

  // Safety net for any orphan expired stock reservations (ADR-008)
  const safetyNet = await expireReservations(db, now);

  return {
    scanned,
    expired,
    skipped,
    failed,
    safetyNetReleased: safetyNet.expiredCount,
  };
}

export interface SlaAlertsJobResult {
  scanned: number;
  warned: number;
  alerted: number;
  skipped: number;
  failed: number;
}

/**
 * `orders.sla_alerts` (every 5m): two-tier unconfirmed-order alerting in business minutes
 * (F3a-06 AC-3, AC-6, AC-7 / WS3):
 * - Tier 1 (warning): `>= orders.confirmationAlertMinutes` (default 30 business min) ->
 *   emits `order.sla_warned`, notifies `orders.notifyEmails` and optional Web Push ONCE.
 * - Tier 2 (escalation): `>= orders.confirmationSlaMinutes` (default 60 business min) ->
 *   emits `order.sla_breached` and sends `order.sla_breach` escalation ONCE.
 */
export async function runSlaAlertsJob(
  deps?: LifecycleJobDeps,
): Promise<SlaAlertsJobResult> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const batchSize = deps?.batchSize ?? DEFAULT_BATCH_SIZE;
  const log = deps?.logger ?? defaultLogger;

  const hoursCache = new Map<string, UnitHoursCacheEntry>();
  const thresholdsCache = new Map<
    string,
    { alertMinutes: number; slaMinutes: number }
  >();

  let scanned = 0;
  let warned = 0;
  let alerted = 0;
  let skipped = 0;
  let failed = 0;
  let cursor: { createdAt: Date; id: string } | null = null;

  while (true) {
    const notYetEscalated = sql`NOT EXISTS (
      SELECT 1 FROM "domain_event" de
      WHERE de."aggregate_type" = 'order'
        AND de."aggregate_id" = ${order.id}::text
        AND de."event_type" = 'order.sla_breached'
    )`;

    const whereClause: SQL | undefined = cursor
      ? and(
          eq(order.status, "PENDING_CONFIRMATION"),
          notYetEscalated,
          or(
            gt(order.createdAt, cursor.createdAt),
            and(eq(order.createdAt, cursor.createdAt), gt(order.id, cursor.id)),
          ),
        )
      : and(eq(order.status, "PENDING_CONFIRMATION"), notYetEscalated);

    const rows: Array<{ id: string; unitId: string; createdAt: Date }> = await db
      .select({
        id: order.id,
        unitId: order.unitId,
        createdAt: order.createdAt,
      })
      .from(order)
      .where(whereClause)
      .orderBy(asc(order.createdAt), asc(order.id))
      .limit(batchSize);

    if (rows.length === 0) break;

    for (const row of rows) {
      scanned += 1;
      try {
        const unitCtx = await getCachedUnitHours(hoursCache, row.unitId, db);
        let thresholds = thresholdsCache.get(row.unitId);
        if (!thresholds) {
          const [alertMinutes, slaMinutes] = await Promise.all([
            getSetting("orders.confirmationAlertMinutes", {
              unitId: row.unitId,
              fresh: true,
              db,
            }),
            getSetting("orders.confirmationSlaMinutes", {
              unitId: row.unitId,
              fresh: true,
              db,
            }),
          ]);
          thresholds = { alertMinutes, slaMinutes };
          thresholdsCache.set(row.unitId, thresholds);
        }

        const { elapsedMinutes, tier } = evaluateUnconfirmedOrderAlertTier(
          unitCtx.hours,
          unitCtx.closures,
          row.createdAt,
          now,
          thresholds.alertMinutes,
          thresholds.slaMinutes,
        );
        if (tier === "none") {
          continue;
        }

        await deps?.beforeProcessOrder?.(row.id);

        const outcome = await db.transaction(async (tx) => {
          const [locked] = await tx
            .select({
              id: order.id,
              unitId: order.unitId,
              status: order.status,
            })
            .from(order)
            .where(eq(order.id, row.id))
            .for("update", { skipLocked: true })
            .limit(1);

          if (!locked || locked.status !== "PENDING_CONFIRMATION") {
            return "skipped" as const;
          }

          if (tier === "warning") {
            const [existingWarn] = await tx
              .select({ id: domainEvent.id })
              .from(domainEvent)
              .where(
                and(
                  eq(domainEvent.aggregateType, "order"),
                  eq(domainEvent.aggregateId, locked.id),
                  eq(domainEvent.eventType, "order.sla_warned"),
                ),
              )
              .limit(1);

            if (existingWarn) {
              return "skipped" as const;
            }

            await emitOrderEvent(tx, {
              type: "order.sla_warned",
              orderId: locked.id,
              payload: {
                unitId: locked.unitId,
                businessMinutes: elapsedMinutes,
                alertMinutes: thresholds.alertMinutes,
              },
            });

            await enqueueOrderEmail(
              tx,
              {
                template: "order.sla_warning",
                orderId: locked.id,
                revision: 0,
              },
              deps?.jobQueue,
            );

            await enqueueOrderPush(
              tx,
              {
                orderId: locked.id,
                unitId: locked.unitId,
                dedupeKey: `push:order.sla_warned:${locked.id}`,
              },
              deps?.jobQueue,
            );

            return "warned" as const;
          }

          const [existingEvent] = await tx
            .select({ id: domainEvent.id })
            .from(domainEvent)
            .where(
              and(
                eq(domainEvent.aggregateType, "order"),
                eq(domainEvent.aggregateId, locked.id),
                eq(domainEvent.eventType, "order.sla_breached"),
              ),
            )
            .limit(1);

          if (existingEvent) {
            return "skipped" as const;
          }

          await emitOrderEvent(tx, {
            type: "order.sla_breached",
            orderId: locked.id,
            payload: {
              unitId: locked.unitId,
              businessMinutes: elapsedMinutes,
              slaMinutes: thresholds.slaMinutes,
            },
          });

          await enqueueOrderEmail(
            tx,
            {
              template: "order.sla_breach",
              orderId: locked.id,
              revision: 0,
            },
            deps?.jobQueue,
          );

          return "alerted" as const;
        });

        if (outcome === "alerted") {
          alerted += 1;
        } else if (outcome === "warned") {
          warned += 1;
        } else {
          skipped += 1;
        }
      } catch (error) {
        failed += 1;
        log.error(
          {
            jobName: "orders.sla_alerts",
            orderId: row.id,
            unitId: row.unitId,
            errorCode: errorCodeOf(error),
          },
          "Unhandled error processing SLA alert; continuing batch",
        );
      }
    }

    const last = rows[rows.length - 1]!;
    cursor = { createdAt: last.createdAt, id: last.id };
    if (rows.length < batchSize) break;
  }

  return { scanned, warned, alerted, skipped, failed };
}

export interface PickupHoldJobResult {
  scanned: number;
  cancelled: number;
  alerted: number;
  skipped: number;
  failed: number;
}

/**
 * `orders.pickup_hold` (every 15m): processes `READY` orders past `orders.pickupHoldHours`:
 * - Unpaid (`pay_at_store`, no payment recorded): `CANCELLED` with reason `no_show` and stock returned (`ORDER_RETURNED`).
 * - Paid: NEVER cancels or refunds; emits `order.pickup_hold_alerted` and alerts unit manager ONCE (F3a-06 AC-4, AC-6, AC-7).
 */
export async function runPickupHoldJob(
  deps?: LifecycleJobDeps,
): Promise<PickupHoldJobResult> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();
  const batchSize = deps?.batchSize ?? DEFAULT_BATCH_SIZE;
  const log = deps?.logger ?? defaultLogger;

  const holdHoursCache = new Map<string, number>();

  let scanned = 0;
  let cancelled = 0;
  let alerted = 0;
  let skipped = 0;
  let failed = 0;
  let cursor: { createdAt: Date; id: string } | null = null;

  while (true) {
    const whereClause: SQL | undefined = cursor
      ? and(
          eq(order.status, "READY"),
          or(
            gt(order.createdAt, cursor.createdAt),
            and(eq(order.createdAt, cursor.createdAt), gt(order.id, cursor.id)),
          ),
        )
      : eq(order.status, "READY");

    const rows: Array<{
      id: string;
      unitId: string;
      paymentMode: "online" | "pay_at_store";
      paidAt: Date | null;
      storePaymentRecordedAt: Date | null;
      readyAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
    }> = await db
      .select({
        id: order.id,
        unitId: order.unitId,
        paymentMode: order.paymentMode,
        paidAt: order.paidAt,
        storePaymentRecordedAt: order.storePaymentRecordedAt,
        readyAt: order.readyAt,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      })
      .from(order)
      .where(whereClause)
      .orderBy(asc(order.createdAt), asc(order.id))
      .limit(batchSize);

    if (rows.length === 0) break;

    for (const row of rows) {
      scanned += 1;
      try {
        let pickupHoldHours = holdHoursCache.get(row.unitId);
        if (pickupHoldHours === undefined) {
          pickupHoldHours = await getSetting("orders.pickupHoldHours", {
            unitId: row.unitId,
            fresh: true,
            db,
          });
          holdHoursCache.set(row.unitId, pickupHoldHours);
        }

        const readyRef = row.readyAt ?? row.updatedAt;
        if (!isPickupHoldExpired(readyRef, now, pickupHoldHours)) {
          continue;
        }

        await deps?.beforeProcessOrder?.(row.id);

        if (!isOrderPaidForLifecycle(row)) {
          const res = await cancelOrder(
            SYSTEM_ACTOR,
            {
              orderId: row.id,
              reasonCode: "no_show",
              returnStock: true,
              expectedStatus: "READY",
            },
            {
              db,
              clock,
              jobQueue: deps?.jobQueue,
            },
          );

          if (isErr(res)) {
            if (res.error.code === "StaleTransition") {
              skipped += 1;
            } else {
              failed += 1;
              log.error(
                {
                  jobName: "orders.pickup_hold",
                  orderId: row.id,
                  unitId: row.unitId,
                  errorCode: res.error.code,
                },
                "Failed to cancel unpaid READY no-show order",
              );
            }
          } else {
            cancelled += 1;
          }
          continue;
        }

        // Paid READY order: NEVER cancel or refund — alert unit manager ONCE
        const outcome = await db.transaction(async (tx) => {
          const [locked] = await tx
            .select({
              id: order.id,
              unitId: order.unitId,
              status: order.status,
            })
            .from(order)
            .where(eq(order.id, row.id))
            .for("update", { skipLocked: true })
            .limit(1);

          if (!locked || locked.status !== "READY") {
            return "skipped" as const;
          }

          const [existingEvent] = await tx
            .select({ id: domainEvent.id })
            .from(domainEvent)
            .where(
              and(
                eq(domainEvent.aggregateType, "order"),
                eq(domainEvent.aggregateId, locked.id),
                eq(domainEvent.eventType, "order.pickup_hold_alerted"),
              ),
            )
            .limit(1);

          if (existingEvent) {
            return "skipped" as const;
          }

          await emitOrderEvent(tx, {
            type: "order.pickup_hold_alerted",
            orderId: locked.id,
            payload: {
              unitId: locked.unitId,
              pickupHoldHours,
            },
          });

          await enqueueOrderEmail(
            tx,
            {
              template: "order.pickup_hold_paid_alert",
              orderId: locked.id,
              revision: 0,
            },
            deps?.jobQueue,
          );

          return "alerted" as const;
        });

        if (outcome === "alerted") {
          alerted += 1;
        } else {
          skipped += 1;
        }
      } catch (error) {
        failed += 1;
        log.error(
          {
            jobName: "orders.pickup_hold",
            orderId: row.id,
            unitId: row.unitId,
            errorCode: errorCodeOf(error),
          },
          "Unhandled error processing pickup hold; continuing batch",
        );
      }
    }

    const last = rows[rows.length - 1]!;
    cursor = { createdAt: last.createdAt, id: last.id };
    if (rows.length < batchSize) break;
  }

  return { scanned, cancelled, alerted, skipped, failed };
}

export interface PurgeCpfResult {
  purgedCount: number;
  retentionDays: number;
}

/**
 * `privacy.purge_cpf` (daily): clears `invoice_cpf_enc` on finalized/cancelled orders
 * older than `privacy.cpfRetentionDays`, and writes an audit entry with only the count (no CPF, F3a-06 AC-5).
 */
export async function runPurgeExpiredInvoiceCpfs(
  deps?: Pick<LifecycleJobDeps, "db" | "clock" | "batchSize">,
): Promise<PurgeCpfResult> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const batchSize = deps?.batchSize ?? 100;

  const retentionDays = await getSetting("privacy.cpfRetentionDays", {
    fresh: true,
    db,
  });
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1_000);

  let purgedCount = 0;

  while (true) {
    const batchCount = await db.transaction(async (tx) => {
      const candidates = await tx
        .select({ id: order.id })
        .from(order)
        .where(
          and(
            isNotNull(order.invoiceCpfEnc),
            inArray(order.status, [...CPF_PURGE_ELIGIBLE_STATUSES]),
            sql`coalesce(${order.completedAt}, ${order.cancelledAt}, ${order.updatedAt}) < ${cutoff}`,
          ),
        )
        .for("update", { skipLocked: true })
        .limit(batchSize);

      if (candidates.length === 0) {
        return 0;
      }

      const ids = candidates.map((c) => c.id);
      await tx
        .update(order)
        .set({ invoiceCpfEnc: null, updatedAt: now })
        .where(inArray(order.id, ids));

      return ids.length;
    });

    purgedCount += batchCount;
    if (batchCount < batchSize) {
      break;
    }
  }

  await recordAudit(db, {
    actor: { id: SYSTEM_ACTOR.id, role: "system" },
    action: "privacy.purge_cpf",
    entityType: "order",
    entityId: null,
    payload: {
      purgedCount,
      retentionDays,
      cutoffIso: cutoff.toISOString(),
    },
  });

  return { purgedCount, retentionDays };
}

/**
 * Deletes `order_access_token` rows expired more than 30 days ago in batches (F3a-06).
 */
export async function purgeExpiredOrderAccessTokens(
  deps?: Pick<LifecycleJobDeps, "db" | "clock" | "batchSize">,
): Promise<{ deletedCount: number }> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const batchSize = deps?.batchSize ?? 200;
  const cutoff = new Date(now.getTime() - ACCESS_TOKEN_RETENTION_MS);

  let deletedCount = 0;

  while (true) {
    const batch = await db
      .select({ id: orderAccessToken.id })
      .from(orderAccessToken)
      .where(sql`${orderAccessToken.expiresAt} < ${cutoff}`)
      .limit(batchSize);

    if (batch.length === 0) break;

    const ids = batch.map((r) => r.id);
    const deleted = await db
      .delete(orderAccessToken)
      .where(inArray(orderAccessToken.id, ids))
      .returning({ id: orderAccessToken.id });

    deletedCount += deleted.length;
    if (batch.length < batchSize) break;
  }

  return { deletedCount };
}
