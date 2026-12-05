import "server-only";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { getOrderPaymentContext } from "@/modules/orders/queries";
import type { PaymentError, PaymentStatusDto, ProviderCredentialsStatusDto } from "./dto";
import { getProviderCredentialsStatus, hasProviderCredentials } from "./env";
import { authorizeOrderPaymentAccess, type PaymentActor } from "./policies";
import { payment } from "./schema";

export { getProviderCredentialsStatus, hasProviderCredentials };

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
