import { createHash } from "node:crypto";
import type { PaymentEventMinimalPayload, PaymentStatus } from "../../dto";
import type { ProviderPaymentSnapshot } from "../../provider";
import type { CieloNotificationDto, CieloSaleResponseDto } from "./dto";

/**
 * Maximum Pix QR Code expiration allowed by Cielo `Cielo2` API (24 hours in seconds).
 * Source: https://docs.cielo.com.br/ecommerce-cielo/docs/pix-cielo
 */
export const CIELO_MAX_QR_EXPIRATION_SECONDS = 86_400;
export const CIELO_MIN_QR_EXPIRATION_SECONDS = 60;

/**
 * Official Cielo E-commerce API 3.0 transactional status table -> normalized domain status.
 * Any unknown status throws `CieloUnknownStatusError` (NEVER defaults to `PAID`).
 *
 * Codes:
 * - 0  NotFinished      -> PENDING
 * - 1  Authorized       -> PENDING
 * - 2  PaymentConfirmed -> PAID
 * - 3  Denied           -> FAILED
 * - 10 Voided           -> CANCELLED
 * - 11 Refunded         -> REFUNDED
 * - 12 Pending          -> PENDING (Pix QR Code generated, awaiting payment)
 * - 13 Aborted          -> FAILED
 * - 20 Scheduled        -> PENDING
 */
export const CIELO_STATUS_MAP: Readonly<Record<number, PaymentStatus>> =
  Object.freeze({
    0: "PENDING",
    1: "PENDING",
    2: "PAID",
    3: "FAILED",
    10: "CANCELLED",
    11: "REFUNDED",
    12: "PENDING",
    13: "FAILED",
    20: "PENDING",
  });

export class CieloUnknownStatusError extends Error {
  readonly code = "CieloUnknownStatus" as const;
  readonly retriable = false;
  readonly rawStatus: number;

  constructor(rawStatus: number) {
    super(`Unrecognized Cielo payment status code: "${String(rawStatus)}".`);
    this.name = "CieloUnknownStatusError";
    this.rawStatus = rawStatus;
  }
}

export function mapCieloStatus(rawStatus: number): PaymentStatus {
  if (!Number.isInteger(rawStatus)) {
    throw new CieloUnknownStatusError(rawStatus);
  }
  const mapped = CIELO_STATUS_MAP[rawStatus];
  if (!mapped) {
    throw new CieloUnknownStatusError(rawStatus);
  }
  return mapped;
}

/**
 * Derives a deterministic, alphanumeric-only `MerchantOrderId` (25 chars, matching Cielo `Cielo2`
 * max length and character restrictions) from the payment `idempotencyKey`.
 */
export function deriveCieloMerchantOrderId(idempotencyKey: string): string {
  const hash = createHash("sha256")
    .update(idempotencyKey, "utf8")
    .digest("hex")
    .slice(0, 23);
  return `SL${hash}`;
}

/**
 * Computes `Payment.QrCode.Expiration` in seconds from `(expiresAt - now)`,
 * clamped to `[60, 86400]` as documented by Cielo (`Cielo2`).
 */
export function computeCieloQrCodeExpirationSeconds(
  expiresAt: Date,
  now: Date,
): number {
  const diffSeconds = Math.ceil((expiresAt.getTime() - now.getTime()) / 1_000);
  if (!Number.isFinite(diffSeconds) || diffSeconds <= CIELO_MIN_QR_EXPIRATION_SECONDS) {
    return CIELO_MIN_QR_EXPIRATION_SECONDS;
  }
  return Math.min(CIELO_MAX_QR_EXPIRATION_SECONDS, diffSeconds);
}

/**
 * Parses Cielo's `"YYYY-MM-DD HH:mm:ss"` (America/Sao_Paulo `-03:00`) or ISO-8601 date string.
 */
export function parseCieloDateOrNull(raw?: string | null): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const cieloLocal = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/,
  );
  if (cieloLocal) {
    const iso = `${cieloLocal[1]}T${cieloLocal[2]}-03:00`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function mapCieloSaleToSnapshot(
  sale: CieloSaleResponseDto,
  now: Date,
): ProviderPaymentSnapshot {
  const p = sale.Payment;
  let status = mapCieloStatus(p.Status);

  // If Cielo reports PaymentConfirmed (2) with a partial VoidedAmount, reflect PARTIALLY_REFUNDED
  if (
    status === "PAID" &&
    typeof p.VoidedAmount === "number" &&
    p.VoidedAmount > 0 &&
    p.VoidedAmount < p.Amount
  ) {
    status = "PARTIALLY_REFUNDED";
  }

  const paidAt =
    status === "PAID" || status === "PARTIALLY_REFUNDED"
      ? (parseCieloDateOrNull(p.ReceivedDate) ?? now)
      : null;

  const failureCode =
    status === "FAILED" || status === "CANCELLED"
      ? p.ProviderReturnCode !== undefined
        ? String(p.ProviderReturnCode)
        : p.ReturnCode !== undefined
          ? String(p.ReturnCode)
          : null
      : null;

  return {
    providerRef: p.PaymentId,
    status,
    amountCents: p.Amount,
    currency: (p.Currency ?? "BRL").toUpperCase(),
    paidAt,
    failureCode,
  };
}

/**
 * Maps a Cielo "Post de Notificação" hint into the minimal domain payload.
 * Because Cielo notifications carry ONLY `PaymentId` and `ChangeType` (no status, no amount,
 * no unique eventId), the payload uses `status: "PENDING"` and `amountCents: 0` as a pure
 * trigger; authoritative state and amount ALWAYS come from `getPayment(PaymentId)`.
 *
 * `eventId` is bucketed per second (`cielo:<PaymentId>:<ChangeType>:<epochSec>`) so:
 * - Immediate duplicate deliveries at the same instant are deduplicated by `UNIQUE (provider, event_id)`.
 * - Subsequent notifications (e.g. forged while pending at T0, real after payment at T1) still trigger `getPayment`.
 */
export function mapCieloNotificationToMinimalPayload(
  notification: CieloNotificationDto,
  now: Date,
): PaymentEventMinimalPayload {
  const epochSec = Math.floor(now.getTime() / 1_000);
  return {
    eventId: `cielo:${notification.PaymentId}:${notification.ChangeType}:${epochSec}`,
    providerRef: notification.PaymentId,
    status: "PENDING",
    amountCents: 0,
    currency: "BRL",
    occurredAt: now.toISOString(),
  };
}
