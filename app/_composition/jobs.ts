import "server-only";
import { z } from "zod";
import { getDb, type AppDatabase } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { getEnv, type AppEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { isOk } from "@/lib/result";
import type { Clock } from "@/lib/time";
import {
  cleanupOrphanMediaFiles,
  purgeOldImportRows,
} from "@/modules/catalog/commands";
import { purgeExpiredFulfillmentCaches } from "@/modules/fulfillment/commands";
import { listStaffTeam } from "@/modules/identity/queries";
import {
  defaultJobQueue,
  purgeOldJobsAndRateLimits,
  registerMaintenanceJobs,
  startWorker,
  stopWorker,
} from "@/modules/jobs/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import {
  registerOrderEmailJobHandler,
  registerOrderPushJobHandler,
  type PushTransport,
  type SendEmailDeps,
} from "@/modules/notifications/commands";
import {
  mintAccessToken,
  purgeExpiredOrderAccessTokens,
  runExpirePendingOrdersJob,
  runExpireReservationsJob,
  runPickupHoldJob,
  runPurgeExpiredInvoiceCpfs,
  runSlaAlertsJob,
  VIEW_TOKEN_TTL_MS,
} from "@/modules/orders/commands";
import { ORDER_REASON_LABELS_PT } from "@/modules/orders/dto";
import { loadOrderEmailContext } from "@/modules/orders/queries";
import {
  registerPaymentProcessEventHandler,
  registerPaymentProcessRefundHandler,
  runExpirePixPaymentsJob,
  runReconcilePaymentsJob,
} from "@/modules/payments/commands";
import {
  EXPIRE_PIX_PAYMENTS_JOB_NAME,
  RECONCILE_PAYMENTS_JOB_NAME,
} from "@/modules/payments/dto";
import { mintPrivacyVerifyToken } from "@/modules/privacy/commands";
import { loadPrivacyEmailContext } from "@/modules/privacy/queries";
import {
  getPublicStoreLegalInfo,
  getSetting,
} from "@/modules/settings/queries";

const GLOBAL_KEY = "__santaLuziaJobsState";

interface GlobalJobsState {
  started: boolean;
  sigtermHooked: boolean;
}

function getGlobalJobsState(): GlobalJobsState {
  const g = globalThis as unknown as Record<string, GlobalJobsState | undefined>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = { started: false, sigtermHooked: false };
  }
  return g[GLOBAL_KEY]!;
}

/**
 * Pure guard deciding whether the in-process worker & scheduler should start (F3-00 AC-9).
 */
export function shouldStartJobs(
  env: Pick<AppEnv, "NODE_ENV" | "NEXT_RUNTIME" | "WORKER_ENABLED">,
): boolean {
  if (env.NODE_ENV === "test") return false;
  if (!env.WORKER_ENABLED) return false;
  if (env.NEXT_RUNTIME && env.NEXT_RUNTIME !== "nodejs") return false;
  return true;
}

function formatLegalFooter(legal: {
  legalName: string | null;
  cnpj: string | null;
  rtName: string | null;
  rtCrf: string | null;
}): string {
  const parts: string[] = [];
  parts.push(legal.legalName || "Santa Luzia Farmácias");
  if (legal.cnpj) parts.push(`CNPJ ${legal.cnpj}`);
  if (legal.rtName) {
    parts.push(
      legal.rtCrf ? `RT ${legal.rtName} (${legal.rtCrf})` : `RT ${legal.rtName}`,
    );
  }
  parts.push("Tubarão/SC");
  return parts.join(" · ");
}

/**
 * Wires the `notifications.send_email` handler on a `JobQueue` with cross-module callbacks
 * (so `modules/notifications` never imports `modules/orders`, F3a-02).
 */
export function wireOrderEmailHandler(
  queue: JobQueue = defaultJobQueue,
  deps?: {
    db?: DbExecutor;
    clock?: Clock;
    sendEmailDeps?: SendEmailDeps;
  },
): void {
  const getExec = () => deps?.db ?? getDb();

  registerOrderEmailJobHandler(queue, {
    loadOrderEmailContext: async (orderId) => {
      const ctx = await loadOrderEmailContext(orderId, { db: getExec() });
      if (!ctx) return null;
      return {
        orderId: ctx.orderId,
        number: ctx.number,
        publicId: ctx.publicId,
        unitId: ctx.unitId,
        unitName: ctx.unitName,
        unitPhone: ctx.unitPhone,
        contactName: ctx.contactName,
        contactEmail: ctx.contactEmail,
        fulfillmentType: ctx.fulfillmentType,
        shippingCents: ctx.shippingCents,
        totalCents: ctx.totalCents,
        deliveryAddressMasked: ctx.deliveryAddressMasked,
        deliverySlotStart: ctx.deliverySlotStart,
        deliverySlotEnd: ctx.deliverySlotEnd,
        pickupHoldHours: ctx.pickupHoldHours,
        expiresAt: ctx.expiresAt,
        reasonLabel: ctx.reasonCode
          ? ORDER_REASON_LABELS_PT[ctx.reasonCode]
          : null,
      };
    },
    mintViewToken: async (orderId, label) => {
      const res = await mintAccessToken(getExec(), orderId, {
        scopes: ["view"],
        ttlMs: VIEW_TOKEN_TTL_MS,
        label,
        clock: deps?.clock,
      });
      return { rawToken: res.rawToken };
    },
    mintPayToken: async (orderId, label) => {
      const exec = getExec();
      const ctx = await loadOrderEmailContext(orderId, { db: exec });
      const ttlMinutes = await getSetting("orders.paymentLinkTtlMinutes", {
        unitId: ctx?.unitId,
        fresh: true,
        db: exec,
      });
      const defaultTtlMs = ttlMinutes * 60 * 1_000;
      const nowMs = (deps?.clock ? deps.clock.now() : new Date()).getTime();
      const remainingMs = ctx?.expiresAt
        ? Math.max(60_000, new Date(ctx.expiresAt).getTime() - nowMs)
        : defaultTtlMs;
      const ttlMs = Math.min(defaultTtlMs, remainingMs);
      const res = await mintAccessToken(exec, orderId, {
        scopes: ["pay", "view"],
        ttlMs,
        label,
        clock: deps?.clock,
      });
      return { rawToken: res.rawToken };
    },
    getLegalFooterText: async () => {
      const legal = await getPublicStoreLegalInfo({ db: getExec() });
      return formatLegalFooter(legal);
    },
    getUnitNotifyEmails: async (unitId) =>
      getSetting("orders.notifyEmails", {
        unitId,
        fresh: true,
        db: getExec(),
      }),
    loadPrivacyEmailContext: async (privacyRequestId) =>
      loadPrivacyEmailContext(privacyRequestId, { db: getExec() }),
    mintPrivacyVerifyToken: async (privacyRequestId) =>
      mintPrivacyVerifyToken(privacyRequestId, { db: getExec() }),
    sendEmailDeps: deps?.sendEmailDeps,
  });
}

const SYSTEM_PUSH_RESOLVER_ACTOR = {
  realm: "staff",
  id: "system:push-dispatcher",
  name: "Sistema",
  email: "system@localhost.localdomain",
  role: "admin",
  unitIds: [],
  isAdmin: true,
} as const;

/**
 * Wires the `notifications.send_push` handler on a `JobQueue` with cross-module callbacks
 * (so `modules/notifications` never imports `modules/orders` or `modules/identity/schema`, F3a-08).
 * Recipients: active staff assigned to the order's unit in `staff_unit`, plus active `admin`s
 * (per `docs/security/permissions.md` and `docs/design/data-model.md`).
 */
export function wireOrderPushHandler(
  queue: JobQueue = defaultJobQueue,
  deps?: {
    db?: DbExecutor;
    clock?: Clock;
    transport?: PushTransport;
    env?: Record<string, string | undefined>;
    rateLimit?: { limit: number; windowSeconds: number };
  },
): void {
  const getExec = () => deps?.db ?? getDb();

  registerOrderPushJobHandler(queue, {
    loadOrderPushContext: async (orderId) => {
      const ctx = await loadOrderEmailContext(orderId, { db: getExec() });
      if (!ctx) return null;
      return {
        orderId: ctx.orderId,
        number: ctx.number,
        unitId: ctx.unitId,
        unitName: ctx.unitName,
      };
    },
    resolveUnitStaffIds: async (unitId) => {
      const teamRes = await listStaffTeam(SYSTEM_PUSH_RESOLVER_ACTOR, {
        db: getExec(),
        clock: deps?.clock,
      });
      if (!isOk(teamRes)) {
        return [];
      }
      return teamRes.value.members
        .filter(
          (member) =>
            member.active &&
            (member.role === "admin" || member.unitIds.includes(unitId)),
        )
        .map((member) => member.id);
    },
    db: deps?.db,
    transport: deps?.transport,
    env: deps?.env,
    rateLimit: deps?.rateLimit,
  });
}

const emptyLifecyclePayloadSchema = z.object({}).strict();

/**
 * Registers all F3a-06 order lifecycle, privacy, and maintenance job handlers & schedules.
 * Every handler is idempotent, receives its clock from `ctx.clock` (never `new Date()`),
 * and runs as a singleton per schedule slot via deterministic `dedupe_key`.
 */
export function registerLifecycleJobs(
  queue: JobQueue = defaultJobQueue,
  deps?: {
    db?: AppDatabase;
    uploadsDir?: string;
    batchSize?: number;
  },
): void {
  queue.registerHandler(
    "orders.expire_pending",
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      await runExpirePendingOrdersJob({
        db: deps?.db,
        clock: ctx.clock,
        jobQueue: queue,
        batchSize: deps?.batchSize,
      });
    },
    { timeoutMs: 60_000 },
  );
  queue.registerSchedule({
    name: "orders.expire_pending",
    every: "1m",
  });

  queue.registerHandler(
    "orders.expire_reservations",
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      await runExpireReservationsJob({
        db: deps?.db,
        clock: ctx.clock,
        jobQueue: queue,
        batchSize: deps?.batchSize,
      });
    },
    { timeoutMs: 60_000 },
  );
  queue.registerSchedule({
    name: "orders.expire_reservations",
    every: "1m",
  });

  queue.registerHandler(
    "orders.sla_alerts",
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      await runSlaAlertsJob({
        db: deps?.db,
        clock: ctx.clock,
        jobQueue: queue,
        batchSize: deps?.batchSize,
      });
    },
    { timeoutMs: 60_000 },
  );
  queue.registerSchedule({
    name: "orders.sla_alerts",
    every: "5m",
  });

  queue.registerHandler(
    "orders.pickup_hold",
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      await runPickupHoldJob({
        db: deps?.db,
        clock: ctx.clock,
        jobQueue: queue,
        batchSize: deps?.batchSize,
      });
    },
    { timeoutMs: 60_000 },
  );
  queue.registerSchedule({
    name: "orders.pickup_hold",
    every: "15m",
  });

  queue.registerHandler(
    "privacy.purge_cpf",
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      await runPurgeExpiredInvoiceCpfs({
        db: deps?.db,
        clock: ctx.clock,
        batchSize: deps?.batchSize,
      });
    },
    { timeoutMs: 120_000 },
  );
  queue.registerSchedule({
    name: "privacy.purge_cpf",
    dailyAt: "03:15",
  });

  queue.registerHandler(
    "maintenance.cleanup",
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      const db = deps?.db;
      const [tokens, jobsAndRl, importRows, orphanMedia, fulfillmentCaches] =
        await Promise.all([
          purgeExpiredOrderAccessTokens({
            db,
            clock: ctx.clock,
            batchSize: deps?.batchSize,
          }),
          purgeOldJobsAndRateLimits({
            db,
            clock: ctx.clock,
            batchSize: deps?.batchSize,
          }),
          purgeOldImportRows({
            db,
            clock: ctx.clock,
            batchSize: deps?.batchSize,
          }),
          cleanupOrphanMediaFiles({
            db,
            clock: ctx.clock,
            uploadsDir: deps?.uploadsDir,
            batchSize: deps?.batchSize,
          }),
          purgeExpiredFulfillmentCaches({
            db,
            clock: ctx.clock,
          }),
        ]);

      logger.info(
        {
          jobName: "maintenance.cleanup",
          deletedAccessTokens: tokens.deletedCount,
          deletedOldJobs: jobsAndRl.deletedJobsCount,
          deletedRateLimits: jobsAndRl.deletedRateLimitsCount,
          deletedImportRows: importRows.deletedCount,
          deletedOrphanMedia: orphanMedia.deletedCount,
          scannedOrphanMedia: orphanMedia.scannedCount,
          deletedGeocodeCache: fulfillmentCaches.deletedGeocodeCount,
          deletedRouteCache: fulfillmentCaches.deletedRouteCount,
        },
        "Daily maintenance cleanup finished",
      );
    },
    { timeoutMs: 120_000 },
  );
  queue.registerSchedule({
    name: "maintenance.cleanup",
    dailyAt: "03:30",
  });

  // F3b-01 & F3b-05: Payment webhook processor, refund processor, Pix expiration (1m), and reconciliation (5m)
  registerPaymentProcessEventHandler(queue, { db: deps?.db });
  registerPaymentProcessRefundHandler(queue, { db: deps?.db });

  queue.registerHandler(
    EXPIRE_PIX_PAYMENTS_JOB_NAME,
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      await runExpirePixPaymentsJob({
        db: deps?.db,
        clock: ctx.clock,
        jobQueue: queue,
        batchSize: deps?.batchSize,
      });
    },
    { timeoutMs: 60_000 },
  );
  queue.registerSchedule({
    name: EXPIRE_PIX_PAYMENTS_JOB_NAME,
    every: "1m",
  });

  queue.registerHandler(
    RECONCILE_PAYMENTS_JOB_NAME,
    emptyLifecyclePayloadSchema,
    async (_data, ctx) => {
      await runReconcilePaymentsJob({
        db: deps?.db,
        clock: ctx.clock,
        jobQueue: queue,
        batchSize: deps?.batchSize,
      });
    },
    { timeoutMs: 60_000 },
  );
  queue.registerSchedule({
    name: RECONCILE_PAYMENTS_JOB_NAME,
    every: "5m",
  });
}

/**
 * Registers all application jobs and starts the worker singleton once per Node.js process
 * (HMR-safe, with graceful SIGTERM shutdown).
 */
export function startJobs(
  envOverride?: Pick<AppEnv, "NODE_ENV" | "NEXT_RUNTIME" | "WORKER_ENABLED">,
): boolean {
  const env = envOverride ?? getEnv();
  if (!shouldStartJobs(env)) {
    return false;
  }

  const state = getGlobalJobsState();
  if (state.started) {
    return false;
  }

  registerMaintenanceJobs();
  wireOrderEmailHandler();
  wireOrderPushHandler();
  registerLifecycleJobs();
  startWorker();
  state.started = true;

  if (!state.sigtermHooked) {
    state.sigtermHooked = true;
    process.once("SIGTERM", () => {
      void stopJobs();
    });
  }

  return true;
}

export async function stopJobs(timeoutMs = 15_000): Promise<void> {
  const state = getGlobalJobsState();
  await stopWorker({ timeoutMs });
  state.started = false;
}
