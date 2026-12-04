import "server-only";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { getEnv, type AppEnv } from "@/lib/env";
import type { Clock } from "@/lib/time";
import {
  defaultJobQueue,
  registerMaintenanceJobs,
  startWorker,
  stopWorker,
} from "@/modules/jobs/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import {
  registerOrderEmailJobHandler,
  type SendEmailDeps,
} from "@/modules/notifications/commands";
import {
  mintAccessToken,
  VIEW_TOKEN_TTL_MS,
} from "@/modules/orders/commands";
import { ORDER_REASON_LABELS_PT } from "@/modules/orders/dto";
import { loadOrderEmailContext } from "@/modules/orders/queries";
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
        totalCents: ctx.totalCents,
        pickupHoldHours: ctx.pickupHoldHours,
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
    sendEmailDeps: deps?.sendEmailDeps,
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
