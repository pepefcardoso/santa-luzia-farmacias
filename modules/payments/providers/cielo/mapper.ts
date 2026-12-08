import { createHash } from "node:crypto";
import type { PaymentEventMinimalPayload, PaymentStatus } from "../../dto";
import type {
  CreateCardChargeResult,
  ProviderPaymentSnapshot,
  ProviderRefundResult,
} from "../../provider";
import type {
  CieloNotificationDto,
  CieloSaleResponseDto,
  CieloVoidResponseDto,
} from "./dto";

/**
 * Maximum `SoftDescriptor` length documented by Cielo E-commerce API 3.0.
 * Cielo formats it on the card statement as `[Nome Fantasia]*[SoftDescriptor]` (alphanumeric, max 13 chars).
 */
export const CIELO_SOFT_DESCRIPTOR_MAX_LENGTH = 13;

/**
 * Cielo 3DS / MPI authentication-required return codes (out of scope for V1 -> FAILED).
 */
export const CIELO_3DS_REQUIRED_CODES: ReadonlySet<string> = new Set([
  "475",
  "476",
  "MPI600",
  "MPI601",
  "MPI900",
  "MPI901",
  "MPI902",
]);

/**
 * Cielo `Void` / partial-cancellation success return codes per official Cielo docs (`0`, `9`).
 */
export const CIELO_VOID_SUCCESS_RETURN_CODES: ReadonlySet<string> = new Set([
  "0",
  "9",
]);

export class CieloInvalidSoftDescriptorError extends Error {
  readonly code = "CieloInvalidSoftDescriptor" as const;
  readonly retriable = false;

  constructor(message: string) {
    super(message);
    this.name = "CieloInvalidSoftDescriptorError";
  }
}

/**
 * Validates and sanitizes `payments.card.statementDescriptor` for Cielo's `SoftDescriptor`:
 * - Strips diacritics and characters outside `[A-Za-z0-9 ]` (collapsing spaces).
 * - Truncates cleanly to 13 characters (Cielo documented limit).
 * - Rejects explicitly with `CieloInvalidSoftDescriptorError` if a non-empty input yields
 *   zero valid alphanumeric characters.
 */
export function sanitizeCieloSoftDescriptor(
  raw?: string | null,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;

  const ascii = trimmed
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (ascii.length === 0) {
    throw new CieloInvalidSoftDescriptorError(
      "SoftDescriptor inválido para Cielo: informe caracteres alfanuméricos.",
    );
  }

  return ascii.slice(0, CIELO_SOFT_DESCRIPTOR_MAX_LENGTH).trim();
}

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

function extractCieloRawReturnCode(
  p: CieloSaleResponseDto["Payment"],
): string | null {
  if (p.ProviderReturnCode !== undefined && String(p.ProviderReturnCode).trim()) {
    return String(p.ProviderReturnCode).trim();
  }
  if (p.ReturnCode !== undefined && String(p.ReturnCode).trim()) {
    return String(p.ReturnCode).trim();
  }
  return null;
}

function formatInternalCieloFailureCode(rawCode: string | null, fallback: string): string {
  if (!rawCode) return fallback;
  const clean = rawCode.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  return clean.length > 0 ? `cielo_${clean}` : fallback;
}

/**
 * Maps a Cielo `CreditCard` or `Pix` sale response into `(status, failureCode)`.
 *
 * CreditCard rules (F3c-03 AC-2):
 * - 3DS / authentication required (`AuthenticationUrl` or `ReturnCode` in `CIELO_3DS_REQUIRED_CODES`)
 *   -> `FAILED` with internal code `authentication_required` (client gets generic message).
 * - `FraudAnalysis.Status === 4` (Review) or `3` (Unfinished) while not settled -> `IN_REVIEW`.
 * - `FraudAnalysis.Status === 2` (Reject) while not settled -> `FAILED` (`fraud_rejected`).
 * - `CreditCard` with `Status === 1` (Authorized, not yet captured) or `12` (Pending) -> `IN_REVIEW`
 *   (NEVER `PAID` before `Status === 2` PaymentConfirmed).
 * - `Status === 2` (`PaymentConfirmed`) -> `PAID` (or `PARTIALLY_REFUNDED` if `0 < VoidedAmount < Amount`).
 * - `Status === 3` (`Denied`) or `13` (`Aborted`) -> `FAILED` with sanitized internal code.
 * - `Status === 10` (`Voided`, same-day) -> `CANCELLED`; `11` (`Refunded`, next-day+) -> `REFUNDED`.
 * - Unknown `Status` -> throws `CieloUnknownStatusError` (NEVER defaults to `PAID`).
 */
export function resolveCieloSaleStatus(
  sale: CieloSaleResponseDto,
): { status: PaymentStatus; failureCode: string | null } {
  const p = sale.Payment;
  const baseStatus = mapCieloStatus(p.Status);
  const rawCode = extractCieloRawReturnCode(p);
  const isCreditCard = p.Type.toLowerCase() === "creditcard";

  // 1. 3DS / Authentication required (F3c-01 & F3c-03 0.6c: treated as FAILED with generic customer message)
  if (
    isCreditCard &&
    ((typeof p.AuthenticationUrl === "string" &&
      p.AuthenticationUrl.trim().length > 0) ||
      (rawCode !== null && CIELO_3DS_REQUIRED_CODES.has(rawCode.toUpperCase())))
  ) {
    return { status: "FAILED", failureCode: "authentication_required" };
  }

  // 2. Antifraud response (when enabled on Cielo account)
  const fraudStatus = p.FraudAnalysis?.Status;
  if (isCreditCard && fraudStatus !== undefined && baseStatus !== "PAID") {
    if (
      (fraudStatus === 4 || fraudStatus === 3) &&
      (p.Status === 0 || p.Status === 1 || p.Status === 12)
    ) {
      return { status: "IN_REVIEW", failureCode: null };
    }
    if (fraudStatus === 2 && baseStatus !== "CANCELLED" && baseStatus !== "REFUNDED") {
      return { status: "FAILED", failureCode: "fraud_rejected" };
    }
  }

  // 3. Credit card authorized/pending (not yet captured despite Capture=true) -> IN_REVIEW
  if (isCreditCard && (p.Status === 1 || p.Status === 12)) {
    return { status: "IN_REVIEW", failureCode: null };
  }

  // 4. Credit card NotFinished (0) without auth URL -> FAILED (aborted/incomplete)
  if (isCreditCard && p.Status === 0) {
    return {
      status: "FAILED",
      failureCode: formatInternalCieloFailureCode(rawCode, "cielo_not_finished"),
    };
  }

  // 5. Partial refund on a captured payment
  let status = baseStatus;
  if (
    status === "PAID" &&
    typeof p.VoidedAmount === "number" &&
    p.VoidedAmount > 0 &&
    p.VoidedAmount < p.Amount
  ) {
    status = "PARTIALLY_REFUNDED";
  }

  const failureCode =
    status === "FAILED" || status === "CANCELLED"
      ? isCreditCard
        ? formatInternalCieloFailureCode(
            rawCode,
            p.Status === 13 ? "cielo_aborted" : "cielo_declined",
          )
        : rawCode
      : null;

  return { status, failureCode };
}

export function mapCieloCardSaleToOutcome(
  sale: CieloSaleResponseDto,
): CreateCardChargeResult {
  const { status, failureCode } = resolveCieloSaleStatus(sale);
  return {
    providerRef: sale.Payment.PaymentId,
    status,
    amountCents: sale.Payment.Amount,
    failureCode,
  };
}

export function mapCieloSaleToSnapshot(
  sale: CieloSaleResponseDto,
  now: Date,
): ProviderPaymentSnapshot {
  const p = sale.Payment;
  const { status, failureCode } = resolveCieloSaleStatus(sale);

  const paidAt =
    status === "PAID" || status === "PARTIALLY_REFUNDED"
      ? (parseCieloDateOrNull(p.CapturedDate ?? p.ReceivedDate) ?? now)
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
 * Maps a Cielo `PUT /1/sales/{PaymentId}/void` response to normalized refund status.
 * - `Status === 10` (Voided, same-day) or `11` (Refunded, next-day+) -> `"done"`.
 * - `Status === 2` (PaymentConfirmed after partial void!) with success `ReturnCode` (`"0"` or `"9"`)
 *   or `ReasonCode === 0` -> `"done"`.
 * - `Status === 3` (Denied) or `13` (Aborted) -> `"failed"`.
 * - `Status === 0 | 1 | 12 | 20` -> `"pending"`.
 * - Unknown `Status` -> throws `CieloUnknownStatusError`.
 */
export function mapCieloVoidStatusToRefundStatus(
  voided: CieloVoidResponseDto,
): ProviderRefundResult["status"] {
  const mappedStatus = mapCieloStatus(voided.Status);
  if (mappedStatus === "REFUNDED" || mappedStatus === "CANCELLED") {
    return "done";
  }
  if (mappedStatus === "FAILED") {
    return "failed";
  }
  if (voided.Status === 2) {
    const returnCode =
      voided.ReturnCode !== undefined ? String(voided.ReturnCode).trim() : null;
    const reasonCode =
      voided.ReasonCode !== undefined ? String(voided.ReasonCode).trim() : null;
    if (
      (returnCode !== null && CIELO_VOID_SUCCESS_RETURN_CODES.has(returnCode)) ||
      reasonCode === "0"
    ) {
      return "done";
    }
    return "failed";
  }
  return "pending";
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
