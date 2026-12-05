import "server-only";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, isOk, ok, type Result } from "@/lib/result";
import type { Clock } from "@/lib/time";
import { getOrderPaymentContext } from "@/modules/orders/queries";
import { getSetting } from "@/modules/settings/queries";
import type { PaymentError, PaymentStatusDto, ProviderCredentialsStatusDto } from "./dto";
import { getProviderCredentialsStatus, hasProviderCredentials } from "./env";
import { authorizeOrderPaymentAccess, type PaymentActor } from "./policies";
import { resolveProviderForMethod } from "./providers/registry";
import { generatePixQrDataUrl } from "./qr";
import { payment } from "./schema";

export {
  generatePixQrDataUrl,
  getProviderCredentialsStatus,
  hasProviderCredentials,
};

/**
 * Returns the latest payment status for a given payment ID (UI polling / order detail).
 * Enforces actor authorization (system, unit-scoped staff, or customer owner).
 */
export async function getPaymentStatus(
  actor: PaymentActor,
  paymentId: string,
  deps?: { db?: DbExecutor; allowAccessLink?: boolean },
): Promise<Result<PaymentStatusDto, PaymentError>> {
  const db = deps?.db ?? getDb();
  const [row] = await db
    .select()
    .from(payment)
    .where(eq(payment.id, paymentId))
    .limit(1);

  if (!row) {
    return err({
      code: "NotFound",
      message: "Pagamento não encontrado.",
    });
  }

  const orderCtx = await getOrderPaymentContext(row.orderId, { db });
  if (!orderCtx) {
    return err({
      code: "NotFound",
      message: "Pagamento não encontrado.",
    });
  }

  const authz = authorizeOrderPaymentAccess(actor, orderCtx, {
    allowAccessLink: deps?.allowAccessLink,
  });
  if (isErr(authz)) {
    return authz;
  }

  return ok({
    paymentId: row.id,
    orderId: row.orderId,
    provider: row.provider,
    method: row.method,
    status: row.status,
    amountCents: row.amountCents,
    pixEmv: row.pixEmv,
    pixExpiresAt: row.pixExpiresAt ? row.pixExpiresAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    needsReview: row.needsReview,
  });
}

/**
 * Returns the most recent payment status for an order (used by UI when polling by orderId).
 */
export async function getLatestOrderPaymentStatus(
  actor: PaymentActor,
  orderId: string,
  deps?: { db?: DbExecutor; allowAccessLink?: boolean },
): Promise<Result<PaymentStatusDto | null, PaymentError>> {
  const db = deps?.db ?? getDb();
  const orderCtx = await getOrderPaymentContext(orderId, { db });
  if (!orderCtx) {
    return err({
      code: "NotFound",
      message: "Pedido não encontrado.",
    });
  }

  const authz = authorizeOrderPaymentAccess(actor, orderCtx, {
    allowAccessLink: deps?.allowAccessLink,
  });
  if (isErr(authz)) {
    return authz;
  }

  const [row] = await db
    .select()
    .from(payment)
    .where(eq(payment.orderId, orderId))
    .orderBy(desc(payment.createdAt))
    .limit(1);

  if (!row) {
    return ok(null);
  }

  return ok({
    paymentId: row.id,
    orderId: row.orderId,
    provider: row.provider,
    method: row.method,
    status: row.status,
    amountCents: row.amountCents,
    pixEmv: row.pixEmv,
    pixExpiresAt: row.pixExpiresAt ? row.pixExpiresAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    needsReview: row.needsReview,
  });
}

export function getPaymentCredentialsSummary(
  source?: Record<string, string | undefined>,
): ProviderCredentialsStatusDto {
  return getProviderCredentialsStatus(source);
}

/**
 * Returns true iff online Pix is enabled in `app_setting` (`fresh: true`) AND
 * the configured Pix provider resolves cleanly in the current runtime environment
 * (rejecting `fake` in production, F3b-02 AC-7).
 */
export async function isOnlinePixAvailable(deps?: {
  db?: DbExecutor;
  clock?: Clock;
  env?: Record<string, string | undefined>;
}): Promise<boolean> {
  const pixEnabled = await getSetting("payments.pix.enabled", {
    db: deps?.db,
    fresh: true,
  });
  if (!pixEnabled) {
    return false;
  }
  const resolved = await resolveProviderForMethod("pix", {
    db: deps?.db,
    clock: deps?.clock,
    env: deps?.env,
  });
  return isOk(resolved);
}
