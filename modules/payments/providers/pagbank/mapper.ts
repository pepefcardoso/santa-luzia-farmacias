import type { PaymentEventMinimalPayload, PaymentStatus } from "../../dto";
import type { ProviderPaymentSnapshot } from "../../provider";
import type { PagBankChargeDto, PagBankOrderResponseDto } from "./dto";

/**
 * Explicit PagBank status -> normalized domain `PaymentStatus` mapping (F3b-03 AC-2).
 * Source: https://developer.pagbank.com.br/reference/objeto-charge (consulted 2026-12-05).
 *
 * Unknown statuses NEVER default to `PAID` and NEVER silently transition state;
 * they throw `PagBankUnknownStatusError`.
 */
export const PAGBANK_STATUS_MAP: Readonly<Record<string, PaymentStatus>> =
  Object.freeze({
    WAITING: "PENDING",
    AUTHORIZED: "PENDING",
    PAID: "PAID",
    IN_ANALYSIS: "IN_REVIEW",
    CANCELED: "CANCELLED",
    DECLINED: "FAILED",
    EXPIRED: "EXPIRED",
  });

export class PagBankUnknownStatusError extends Error {
  readonly code = "PagBankUnknownStatus" as const;
  readonly retriable = false;
  readonly rawStatus: string;

  constructor(rawStatus: string) {
    super(`Status PagBank desconhecido: "${rawStatus}".`);
    this.name = "PagBankUnknownStatusError";
    this.rawStatus = rawStatus;
  }
}

export function mapPagBankStatus(rawStatus: string): PaymentStatus {
  const normalized = rawStatus.trim().toUpperCase();
  const mapped = PAGBANK_STATUS_MAP[normalized];
  if (!mapped) {
    throw new PagBankUnknownStatusError(rawStatus);
  }
  return mapped;
}

export function mapPagBankChargeStatus(charge: PagBankChargeDto): PaymentStatus {
  const baseStatus = mapPagBankStatus(charge.status);
  const refunded = charge.amount.summary?.refunded ?? 0;
  const total = charge.amount.summary?.total ?? charge.amount.value;

  if (refunded > 0 && (baseStatus === "PAID" || baseStatus === "CANCELLED")) {
    if (total > 0 && refunded >= total) {
      return "REFUNDED";
    }
    return "PARTIALLY_REFUNDED";
  }

  return baseStatus;
}

export function parseIsoDateOrNull(raw: string | undefined): Date | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return null;
  return new Date(ms);
}

export function formatPagBankExpirationDate(date: Date): string {
  return date.toISOString();
}

function selectPrimaryCharge(
  charges: readonly PagBankChargeDto[] | undefined,
): PagBankChargeDto | null {
  if (!charges || charges.length === 0) return null;
  // Prefer a PAID charge if multiple charges exist on the order, otherwise latest charge
  const paidCharge = charges.find(
    (c) => c.status.trim().toUpperCase() === "PAID",
  );
  return paidCharge ?? charges[charges.length - 1] ?? null;
}

export function findPaidChargeId(order: PagBankOrderResponseDto): string | null {
  const charges = order.charges ?? [];
  const paidCharge = charges.find(
    (c) => c.status.trim().toUpperCase() === "PAID",
  );
  if (paidCharge) return paidCharge.id;

  // Allow idempotent refund retries when the previously PAID charge is already CANCELED/refunded
  const alreadyRefundedCharge = charges.find((c) => {
    const status = c.status.trim().toUpperCase();
    const refunded = c.amount.summary?.refunded ?? 0;
    const paid = c.amount.summary?.paid ?? 0;
    return status === "CANCELED" && (refunded > 0 || paid > 0);
  });
  return alreadyRefundedCharge?.id ?? null;
}

/**
 * Converts a validated PagBank Order response into a normalized `ProviderPaymentSnapshot`.
 */
export function mapPagBankOrderToSnapshot(
  order: PagBankOrderResponseDto,
  now: Date = new Date(),
): ProviderPaymentSnapshot {
  const primaryCharge = selectPrimaryCharge(order.charges);
  if (primaryCharge) {
    const status = mapPagBankChargeStatus(primaryCharge);
    const paidAt =
      status === "PAID"
        ? (parseIsoDateOrNull(primaryCharge.paid_at) ??
          parseIsoDateOrNull(primaryCharge.created_at))
        : null;
    const failureCode =
      status === "FAILED"
        ? (primaryCharge.payment_response?.code ?? "pagbank_declined")
        : null;

    return {
      providerRef: order.id,
      status,
      amountCents: primaryCharge.amount.value,
      currency: primaryCharge.amount.currency || "BRL",
      paidAt,
      failureCode,
    };
  }

  const qr = order.qr_codes?.[0];
  if (qr) {
    const expiresAt = parseIsoDateOrNull(qr.expiration_date);
    const isExpired = expiresAt !== null && expiresAt.getTime() <= now.getTime();
    return {
      providerRef: order.id,
      status: isExpired ? "EXPIRED" : "PENDING",
      amountCents: qr.amount.value,
      currency: "BRL",
      paidAt: null,
      failureCode: null,
    };
  }

  throw new PagBankUnknownStatusError("ORDER_WITHOUT_CHARGE_OR_QR");
}

/**
 * Extracts ONLY the minimal domain payload (ids, status, amounts) from a PagBank Order webhook.
 * Strips all customer/shipping/PII fields (F3b-01 AC-10, F3b-03).
 */
export function mapPagBankWebhookToMinimalPayload(
  order: PagBankOrderResponseDto,
  now: Date = new Date(),
): PaymentEventMinimalPayload {
  const primaryCharge = selectPrimaryCharge(order.charges);

  if (primaryCharge) {
    const status = mapPagBankChargeStatus(primaryCharge);
    const occurredAtDate =
      parseIsoDateOrNull(primaryCharge.paid_at) ??
      parseIsoDateOrNull(primaryCharge.created_at) ??
      parseIsoDateOrNull(order.created_at) ??
      now;
    const occurredAt = occurredAtDate.toISOString();
    const rawStatus = primaryCharge.status.trim().toUpperCase();
    const refunded = primaryCharge.amount.summary?.refunded ?? 0;

    return {
      eventId: `pagbank:${order.id}:${primaryCharge.id}:${rawStatus}:${refunded}`,
      providerRef: order.id,
      status,
      amountCents: primaryCharge.amount.value,
      currency: primaryCharge.amount.currency || "BRL",
      occurredAt,
    };
  }

  const qr = order.qr_codes?.[0];
  if (qr) {
    const snapshot = mapPagBankOrderToSnapshot(order, now);
    const occurredAt = (parseIsoDateOrNull(order.created_at) ?? now).toISOString();
    return {
      eventId: `pagbank:${order.id}:${qr.id}:${snapshot.status}`,
      providerRef: order.id,
      status: snapshot.status,
      amountCents: snapshot.amountCents,
      currency: snapshot.currency,
      occurredAt,
    };
  }

  throw new PagBankUnknownStatusError("ORDER_WITHOUT_CHARGE_OR_QR");
}
