import "server-only";
import type { DbExecutor } from "@/lib/db/types";
import { getEnv } from "@/lib/env";
import {
  hasPublishedProductWithImage,
  hasSellableCategory,
} from "@/modules/catalog/queries";
import { hasActiveAdminWith2fa } from "@/modules/identity/queries";
import { hasUnitStockReview } from "@/modules/inventory/queries";
import { isMailConfigured } from "@/modules/notifications/queries";
import type {
  CheckoutReadinessProbes,
  StoreReadinessProbes,
  StoreReadinessReport,
  UnitCheckoutReadinessReport,
} from "@/modules/settings/dto";
import {
  evaluateStoreReadiness,
  evaluateUnitCheckoutReadiness,
  type EvaluateReadinessOptions,
} from "@/modules/settings/queries";

export function buildCheckoutReadinessProbes(deps?: {
  db?: DbExecutor;
}): CheckoutReadinessProbes {
  return {
    hasUnitStockReview: (unitId: string) =>
      hasUnitStockReview(unitId, { db: deps?.db }),
  };
}

export async function getUnitCheckoutReadinessReport(
  unitId: string,
  deps?: { db?: DbExecutor },
): Promise<UnitCheckoutReadinessReport> {
  return evaluateUnitCheckoutReadiness(unitId, {
    db: deps?.db,
    probes: buildCheckoutReadinessProbes(deps),
  });
}

export function buildStoreReadinessProbes(deps?: {
  db?: DbExecutor;
  envSource?: Record<string, string | undefined>;
}): StoreReadinessProbes {
  return {
    hasSellableCategory: () => hasSellableCategory({ db: deps?.db }),
    hasPublishedProductWithImage: () =>
      hasPublishedProductWithImage({ db: deps?.db }),
    isMailConfigured: () => isMailConfigured(deps?.envSource),
    hasActiveAdminWith2fa: () => hasActiveAdminWith2fa({ db: deps?.db }),
    cspMode: () => getEnv().CSP_MODE,
  };
}

export async function getStoreReadinessReport(
  options?: Omit<EvaluateReadinessOptions, "probes"> & {
    envSource?: Record<string, string | undefined>;
  },
): Promise<StoreReadinessReport> {
  return evaluateStoreReadiness({
    ...options,
    probes: buildStoreReadinessProbes({
      db: options?.db,
      envSource: options?.envSource,
    }),
  });
}
