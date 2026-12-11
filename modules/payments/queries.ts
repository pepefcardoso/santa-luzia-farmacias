import "server-only";
import { and, desc, eq, gt, inArray, lte } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { consume } from "@/lib/rate-limit";
import { err, isErr, isOk, ok, type Result } from "@/lib/result";
import { EMPTY_CSP_ORIGINS, type CspExtraOrigins } from "@/lib/security-headers";
import { systemClock, type Clock } from "@/lib/time";
import {
  getOrderBasicMetaMap,
  getOrderPaymentContext,
} from "@/modules/orders/queries";
import { getSetting } from "@/modules/settings/queries";
import {
  CARD_LOCKOUT_WINDOW_MS,
  CARD_MAX_FAILED_ATTEMPTS,
  computeDoneRefundedCents,
  computeInstallments,
  computePendingRefundedCents,
  computeRefundableBalanceCents,
  listPaymentPendenciesInputSchema,
  STUCK_REFUND_THRESHOLD_MS,
  type CardPaymentConfigDto,
  type ListPaymentPendenciesInput,
  type OrderPaymentsPanelDto,
  type PaymentDto,
  type PaymentError,
  type PaymentPendenciesDto,
  type PaymentPendencyRefundItemDto,
  type PaymentPendencyReviewItemDto,
  type PaymentProviderName,
  type PaymentStatusDto,
  type ProviderCredentialsStatusDto,
  type RefundDto,
} from "./dto";
import { getProviderCredentialsStatus, hasProviderCredentials } from "./env";
import {
  authorizeOrderPaymentAccess,
  authorizeStaffPaymentAction,
  type PaymentActor,
} from "./policies";
import {
  getProviderCspOrigins,
  resolveCieloSopClientConfig,
  resolveProviderForMethod,
} from "./providers/registry";
import { generatePixQrDataUrl } from "./qr";
import { payment, refund, type PaymentRow, type RefundRow } from "./schema";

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

/**
 * Returns true iff online credit card is enabled in `app_setting` (`fresh: true`) AND
 * the configured card provider resolves cleanly and supports `creditCard`.
 */
export async function isOnlineCardAvailable(deps?: {
  db?: DbExecutor;
  clock?: Clock;
  env?: Record<string, string | undefined>;
}): Promise<boolean> {
  const cardEnabled = await getSetting("payments.card.enabled", {
    db: deps?.db,
    fresh: true,
  });
  if (!cardEnabled) {
    return false;
  }
  const resolved = await resolveProviderForMethod("credit_card", {
    db: deps?.db,
    clock: deps?.clock,
    env: deps?.env,
  });
  return isOk(resolved) && resolved.value.capabilities.creditCard;
}

/**
 * Computes whether an order is currently locked out of card attempts (3 failures in 30 min)
 * without exposing any internal attempt counter (F3c-01 AC-4).
 */
export async function getCardLockoutState(
  orderId: string,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<{ locked: boolean; retryAfterIso: string | null }> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const windowStart = new Date(now.getTime() - CARD_LOCKOUT_WINDOW_MS);

  const recentFailures = await db
    .select({ createdAt: payment.createdAt })
    .from(payment)
    .where(
      and(
        eq(payment.orderId, orderId),
        eq(payment.method, "credit_card"),
        eq(payment.status, "FAILED"),
        gt(payment.createdAt, windowStart),
      ),
    )
    .orderBy(desc(payment.createdAt))
    .limit(CARD_MAX_FAILED_ATTEMPTS);

  if (recentFailures.length >= CARD_MAX_FAILED_ATTEMPTS) {
    return {
      locked: true,
      retryAfterIso: new Date(
        recentFailures[0]!.createdAt.getTime() + CARD_LOCKOUT_WINDOW_MS,
      ).toISOString(),
    };
  }
  return { locked: false, retryAfterIso: null };
}

/**
 * Returns CSP extra origins ONLY for the currently active card provider when `payments.card.enabled`
 * is true; returns empty origins otherwise (F3c-01 AC-6).
 */
export async function getActiveCardCspOrigins(deps?: {
  db?: DbExecutor;
  cspOverrides?: Partial<Record<PaymentProviderName, CspExtraOrigins>>;
  env?: Record<string, string | undefined>;
}): Promise<CspExtraOrigins> {
  const cardEnabled = await getSetting("payments.card.enabled", {
    db: deps?.db,
    fresh: true,
  });
  if (!cardEnabled) {
    return EMPTY_CSP_ORIGINS;
  }
  const providerName = await getSetting("payments.card.provider", {
    db: deps?.db,
    fresh: true,
  });
  return getProviderCspOrigins(providerName, deps?.cspOverrides, deps?.env);
}

/**
 * Loads server-computed credit card configuration, installment options, and lockout state
 * for `/pagar/[publicId]` (F3c-01).
 */
export async function getCardPaymentConfigForOrder(
  orderTotalCents: number,
  orderId: string,
  deps?: {
    db?: DbExecutor;
    clock?: Clock;
    env?: Record<string, string | undefined>;
  },
): Promise<CardPaymentConfigDto> {
  const db = deps?.db ?? getDb();
  const [cardEnabled, maxInstallmentsSetting, minInstallmentCents, lockout] =
    await Promise.all([
      getSetting("payments.card.enabled", { db, fresh: true }),
      getSetting("payments.card.maxInstallments", { db, fresh: true }),
      getSetting("payments.card.minInstallmentCents", { db, fresh: true }),
      getCardLockoutState(orderId, { db, clock: deps?.clock }),
    ]);

  if (!cardEnabled) {
    return {
      enabled: false,
      provider: null,
      maxInstallments: maxInstallmentsSetting,
      minInstallmentCents,
      installments: [],
      lockedUntilIso: null,
    };
  }

  const resolved = await resolveProviderForMethod("credit_card", {
    db,
    clock: deps?.clock,
    env: deps?.env,
  });
  if (isErr(resolved) || !resolved.value.capabilities.creditCard) {
    return {
      enabled: false,
      provider: null,
      maxInstallments: maxInstallmentsSetting,
      minInstallmentCents,
      installments: [],
      lockedUntilIso: null,
    };
  }

  const effectiveMax = Math.min(
    maxInstallmentsSetting,
    resolved.value.capabilities.maxInstallments,
  );
  const installments = computeInstallments(
    orderTotalCents,
    effectiveMax,
    minInstallmentCents,
  );

  const cieloSop =
    resolved.value.name === "cielo" && !lockout.locked
      ? await resolveCieloSopClientConfig(deps?.env)
      : undefined;

  return {
    enabled: true,
    provider: resolved.value.name,
    maxInstallments: effectiveMax,
    minInstallmentCents,
    installments,
    lockedUntilIso: lockout.retryAfterIso,
    ...(cieloSop ? { cieloSop } : {}),
  };
}

export const CIELO_SOP_REFRESH_PER_ORDER_LIMIT = 10;
export const CIELO_SOP_REFRESH_WINDOW_SECONDS = 600;

export interface RefreshCieloSopAccessTokenDto {
  readonly accessToken: string;
  readonly accessTokenTtlSeconds: number | null;
}

/**
 * Re-issues a single-use Cielo Silent Order Post `AccessToken` for a payable order (REV-1, FIX-B, FIX-C).
 * - Refuses before touching `rate_limit` or Cielo if actor lacks access, order is not `AWAITING_PAYMENT`
 *   or expired, Cielo card is disabled, or order is locked out (3 failures / 30 min).
 * - Enforces a per-order rate limit (`10 / 10 min`) and optional per-order+IP bucket via `lib/rate-limit.ts`
 *   BEFORE calling Cielo so rotating IPs cannot abuse upstream OAuth2/SOP endpoints (FIX-C).
 */
export async function refreshCieloSopAccessTokenForOrder(
  actor: PaymentActor,
  orderId: string,
  deps?: {
    db?: DbExecutor;
    clock?: Clock;
    env?: Record<string, string | undefined>;
    allowAccessLink?: boolean;
    clientIp?: string;
  },
): Promise<Result<RefreshCieloSopAccessTokenDto, PaymentError>> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const orderCtx = await getOrderPaymentContext(orderId, { db, clock });
  if (!orderCtx) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const authz = authorizeOrderPaymentAccess(actor, orderCtx, {
    allowAccessLink: deps?.allowAccessLink,
  });
  if (isErr(authz)) {
    return authz;
  }

  if (
    orderCtx.status !== "AWAITING_PAYMENT" ||
    (orderCtx.expiresAt !== null && orderCtx.expiresAt.getTime() <= now.getTime())
  ) {
    return err({
      code: "InvalidState",
      message: "Este pedido não está mais disponível para pagamento.",
    });
  }

  const [cardEnabled, lockout] = await Promise.all([
    getSetting("payments.card.enabled", { db, fresh: true }),
    getCardLockoutState(orderId, { db, clock }),
  ]);

  if (lockout.locked) {
    return err({
      code: "CardAttemptsLocked",
      message:
        "Tentativas de pagamento com cartão temporariamente bloqueadas para este pedido.",
      retryAfterIso: lockout.retryAfterIso ?? undefined,
    });
  }

  if (!cardEnabled) {
    return err({
      code: "PaymentMethodDisabled",
      message: "Pagamento com cartão não está disponível no momento.",
    });
  }

  const resolved = await resolveProviderForMethod("credit_card", {
    db,
    clock,
    env: deps?.env,
  });
  if (
    isErr(resolved) ||
    !resolved.value.capabilities.creditCard ||
    resolved.value.name !== "cielo"
  ) {
    return err({
      code: "PaymentMethodDisabled",
      message: "Pagamento com cartão não está disponível no momento.",
    });
  }

  // FIX-C: Per-order rate limit consumed ONLY after validating order exists and is payable,
  // and BEFORE calling Cielo. Protects against rotating-IP abuse on a single valid order.
  const orderRl = await consume(
    `pay:cielo_sop_token:order:${orderId}`,
    {
      limit: CIELO_SOP_REFRESH_PER_ORDER_LIMIT,
      windowSeconds: CIELO_SOP_REFRESH_WINDOW_SECONDS,
    },
    { db, clock },
  );
  if (!orderRl.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((orderRl.resetAt.getTime() - now.getTime()) / 1_000),
    );
    return err({
      code: "RateLimited",
      message: "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
      retryAfterSeconds,
    });
  }

  if (deps?.clientIp) {
    const ipRl = await consume(
      `pay:cielo_sop_token:${orderId}:${deps.clientIp}`,
      {
        limit: CIELO_SOP_REFRESH_PER_ORDER_LIMIT,
        windowSeconds: CIELO_SOP_REFRESH_WINDOW_SECONDS,
      },
      { db, clock },
    );
    if (!ipRl.allowed) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((ipRl.resetAt.getTime() - now.getTime()) / 1_000),
      );
      return err({
        code: "RateLimited",
        message: "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
        retryAfterSeconds,
      });
    }
  }

  const sopConfig = await resolveCieloSopClientConfig(deps?.env);
  if (!sopConfig?.accessToken) {
    return err({
      code: "ProviderError",
      message:
        "Não foi possível preparar o pagamento com cartão no momento. Tente novamente ou utilize o Pix.",
    });
  }

  return ok({
    accessToken: sopConfig.accessToken,
    accessTokenTtlSeconds: sopConfig.accessTokenTtlSeconds ?? null,
  });
}

function mapPaymentRow(row: PaymentRow): PaymentDto {
  return {
    id: row.id,
    orderId: row.orderId,
    provider: row.provider,
    method: row.method,
    status: row.status,
    amountCents: row.amountCents,
    installments: row.installments,
    providerRef: row.providerRef,
    pixEmv: row.pixEmv,
    pixExpiresAt: row.pixExpiresAt ? row.pixExpiresAt.toISOString() : null,
    failureCode: row.failureCode,
    needsReview: row.needsReview,
    reviewReason: row.reviewReason,
    idempotencyKey: row.idempotencyKey,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapRefundRow(row: RefundRow): RefundDto {
  return {
    id: row.id,
    paymentId: row.paymentId,
    orderId: row.orderId,
    amountCents: row.amountCents,
    status: row.status,
    providerRef: row.providerRef,
    idempotencyKey: row.idempotencyKey,
    failureCode: row.failureCode,
    attempts: row.attempts,
    reason: row.reason,
    requestedBy: row.requestedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Loads payments, refunds, refundable balance, and server-computed permissions for
 * the Payment block on `/admin/pedidos/[number]` (F3b-05).
 * Cross-unit staff receive `NotFound` (404).
 */
export async function getOrderPaymentsForStaff(
  actor: PaymentActor,
  orderId: string,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<OrderPaymentsPanelDto, PaymentError>> {
  const db = deps?.db ?? getDb();
  const orderCtx = await getOrderPaymentContext(orderId, {
    db,
    clock: deps?.clock,
  });
  if (!orderCtx) {
    return err({ code: "NotFound", message: "Pedido não encontrado." });
  }

  const viewAuthz = authorizeOrderPaymentAccess(actor, orderCtx);
  if (isErr(viewAuthz)) {
    return viewAuthz;
  }

  const canRefund = isOk(
    authorizeStaffPaymentAction(actor, "payment.refund", orderCtx.unitId),
  );

  const [paymentRows, refundRows] = await Promise.all([
    db
      .select()
      .from(payment)
      .where(eq(payment.orderId, orderId))
      .orderBy(desc(payment.createdAt)),
    db
      .select()
      .from(refund)
      .where(eq(refund.orderId, orderId))
      .orderBy(desc(refund.createdAt)),
  ]);

  const paidPayments = paymentRows.filter(
    (p) =>
      p.status === "PAID" ||
      p.status === "PARTIALLY_REFUNDED" ||
      p.status === "REFUNDED",
  );
  const paidTotalCents = paidPayments.reduce((sum, p) => sum + p.amountCents, 0);
  const refundedDoneCents = computeDoneRefundedCents(refundRows);
  const refundPendingCents = computePendingRefundedCents(refundRows);

  const balanceByPaymentId = new Map<string, number>();
  let refundableBalanceCents = 0;
  for (const p of paidPayments) {
    if (p.status === "PAID" || p.status === "PARTIALLY_REFUNDED") {
      const pRefunds = refundRows.filter((r) => r.paymentId === p.id);
      const bal = computeRefundableBalanceCents(p.amountCents, pRefunds);
      balanceByPaymentId.set(p.id, bal);
      refundableBalanceCents += bal;
    } else {
      balanceByPaymentId.set(p.id, 0);
    }
  }

  return ok({
    orderId,
    payments: paymentRows.map(mapPaymentRow),
    refunds: refundRows.map((r) => ({
      ...mapRefundRow(r),
      canRetry:
        canRefund &&
        r.status === "failed" &&
        r.amountCents <= (balanceByPaymentId.get(r.paymentId) ?? 0),
    })),
    paidTotalCents,
    refundedDoneCents,
    refundPendingCents,
    refundableBalanceCents,
    canRequestRefund: canRefund && refundableBalanceCents > 0,
  });
}

/**
 * Lists payment pendencies for `/admin/pagamentos/pendencias` (F3b-05 AC-7, AC-8):
 * - Refunds `requested` for more than 15 minutes
 * - Refunds `failed`
 * - Payments `needs_review = true`
 * Strictly restricted to unit `manager` or `admin` (`payment.refund`).
 * Cross-unit `unitId` returns `NotFound` (404). Contains ZERO customer PII.
 */
export async function listPaymentPendencies(
  actor: PaymentActor,
  rawInput?: ListPaymentPendenciesInput,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<PaymentPendenciesDto, PaymentError>> {
  const parsed = listPaymentPendenciesInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message: parsed.error.issues[0]?.message ?? "Filtro inválido.",
    });
  }

  if (actor.realm !== "staff" && actor.realm !== "system") {
    return err({
      code: "Forbidden",
      message: "Acesso restrito a gerentes e administradores.",
    });
  }

  const requestedUnitId = parsed.data.unitId;
  let allowedUnitIds: Set<string> | null = null; // null => all units (admin / system)

  if (actor.realm === "staff") {
    if (requestedUnitId) {
      const authz = authorizeStaffPaymentAction(
        actor,
        "payment.refund",
        requestedUnitId,
      );
      if (isErr(authz)) {
        return authz;
      }
      allowedUnitIds = new Set([requestedUnitId]);
    } else if (actor.isAdmin) {
      allowedUnitIds = null;
    } else {
      if (actor.unitIds.length === 0) {
        return err({
          code: "Forbidden",
          message: "Nenhuma unidade atribuída.",
        });
      }
      const authz = authorizeStaffPaymentAction(
        actor,
        "payment.refund",
        actor.unitIds[0]!,
      );
      if (isErr(authz)) {
        return authz;
      }
      allowedUnitIds = new Set(actor.unitIds);
    }
  } else if (requestedUnitId) {
    allowedUnitIds = new Set([requestedUnitId]);
  }

  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const stuckCutoff = new Date(now.getTime() - STUCK_REFUND_THRESHOLD_MS);

  const [stuckRefundRows, failedRefundRows, reviewPaymentRows] =
    await Promise.all([
      db
        .select()
        .from(refund)
        .where(
          and(
            eq(refund.status, "requested"),
            lte(refund.createdAt, stuckCutoff),
          ),
        )
        .orderBy(desc(refund.createdAt))
        .limit(200),
      db
        .select()
        .from(refund)
        .where(eq(refund.status, "failed"))
        .orderBy(desc(refund.updatedAt))
        .limit(200),
      db
        .select()
        .from(payment)
        .where(eq(payment.needsReview, true))
        .orderBy(desc(payment.updatedAt))
        .limit(200),
    ]);

  const allOrderIds = [
    ...stuckRefundRows.map((r) => r.orderId),
    ...failedRefundRows.map((r) => r.orderId),
    ...reviewPaymentRows.map((p) => p.orderId),
  ];
  const allRefundPaymentIds = Array.from(
    new Set([
      ...stuckRefundRows.map((r) => r.paymentId),
      ...failedRefundRows.map((r) => r.paymentId),
    ]),
  );

  const [orderMetaMap, refundPayments] = await Promise.all([
    getOrderBasicMetaMap(allOrderIds, { db }),
    allRefundPaymentIds.length > 0
      ? db
          .select({ id: payment.id, provider: payment.provider })
          .from(payment)
          .where(inArray(payment.id, allRefundPaymentIds))
      : Promise.resolve([]),
  ]);

  const providerByPaymentId = new Map(
    refundPayments.map((p) => [p.id, p.provider]),
  );

  const isUnitAllowed = (unitId: string): boolean =>
    allowedUnitIds === null || allowedUnitIds.has(unitId);

  const toRefundItem = (
    r: RefundRow,
    canRetry: boolean,
  ): PaymentPendencyRefundItemDto | null => {
    const meta = orderMetaMap.get(r.orderId);
    if (!meta || !isUnitAllowed(meta.unitId)) return null;
    return {
      id: r.id,
      paymentId: r.paymentId,
      orderId: r.orderId,
      orderNumber: meta.number,
      unitId: meta.unitId,
      unitName: meta.unitName,
      provider: providerByPaymentId.get(r.paymentId) ?? "fake",
      amountCents: r.amountCents,
      status: r.status,
      reason: r.reason,
      failureCode: r.failureCode,
      attempts: r.attempts,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      canRetry,
    };
  };

  const stuckRequestedRefunds = stuckRefundRows
    .map((r) => toRefundItem(r, false))
    .filter((item): item is PaymentPendencyRefundItemDto => item !== null);

  const failedRefunds = failedRefundRows
    .map((r) => toRefundItem(r, true))
    .filter((item): item is PaymentPendencyRefundItemDto => item !== null);

  const needsReviewPayments: PaymentPendencyReviewItemDto[] = [];
  for (const p of reviewPaymentRows) {
    const meta = orderMetaMap.get(p.orderId);
    if (!meta || !isUnitAllowed(meta.unitId)) continue;
    needsReviewPayments.push({
      id: p.id,
      orderId: p.orderId,
      orderNumber: meta.number,
      unitId: meta.unitId,
      unitName: meta.unitName,
      provider: p.provider,
      method: p.method,
      status: p.status,
      amountCents: p.amountCents,
      reviewReason: p.reviewReason,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    });
  }

  return ok({
    stuckRequestedRefunds,
    failedRefunds,
    needsReviewPayments,
    generatedAt: now.toISOString(),
  });
}
