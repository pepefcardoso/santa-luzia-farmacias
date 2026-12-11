import type { CieloSopClientConfig, CieloSopProvider } from "@/modules/payments/dto";

/**
 * Pure helpers and minimal TypeScript contract for Cielo's official self-hosted
 * `silentorderpost-1.0.min.js` (F3c-04 AC-6).
 *
 * Every option name, CSS class, and validation rule below is derived directly from
 * `public/vendor/cielo/silentorderpost-1.0.min.js`:
 * - Global function: `bpSop_silentOrderPost(options)`
 * - Classes read by `bpSop_getElementValue`:
 *   `.bp-sop-cardholdername`, `.bp-sop-cardnumber`, `.bp-sop-cardexpirationdate`, `.bp-sop-cardcvv`
 * - Options merged by `bpSop_mergeOptions(e, defaultOptions)`:
 *   `accessToken`, `environment`, `provider` ("braspag" | "cielo"), `language` ("PT" uppercase),
 *   `cvvrequired` (lowercase boolean), `mod10required`, `enableBinQuery`, `enableVerifyCard`,
 *   `enableTokenize`, `onSuccess`, `onError`, `onInvalid`.
 */

export const CIELO_SOP_SCRIPT_SRC = "/vendor/cielo/silentorderpost-1.0.min.js";

/**
 * Explicit proactive refresh margin before the Cielo SOP `AccessToken` TTL expires (REV-1, FIX-B).
 * Any token within 2 minutes of its monotonic deadline is refreshed server-side before invoking `bpSop_silentOrderPost`.
 */
export const CIELO_SOP_TOKEN_REFRESH_MARGIN_MS = 2 * 60 * 1_000;

/**
 * Computes a local monotonic deadline (`performance.now()` domain) from a server-computed TTL in seconds (FIX-B).
 * Immune to browser wall-clock skew (`Date.now()`).
 */
export function computeMonotonicTokenDeadlineMs(
  ttlSeconds: number | null | undefined,
  nowMonotonicMs: number,
): number | null {
  if (typeof ttlSeconds !== "number" || !Number.isFinite(ttlSeconds)) {
    return null;
  }
  return nowMonotonicMs + ttlSeconds * 1_000;
}

export function isCieloSopTokenNearExpiry(
  deadlineMonotonicMs: number | null | undefined,
  nowMonotonicMs: number,
  marginMs: number = CIELO_SOP_TOKEN_REFRESH_MARGIN_MS,
): boolean {
  if (deadlineMonotonicMs === null || deadlineMonotonicMs === undefined) {
    return false;
  }
  if (!Number.isFinite(deadlineMonotonicMs)) {
    return true;
  }
  return nowMonotonicMs >= deadlineMonotonicMs - marginMs;
}

/**
 * Formats a customer-facing PT-BR message when `refreshCieloSopAccessTokenAction` fails (FIX-G).
 * Preserves the server's generic `RATE_LIMITED` message and `retryAfterSeconds` hint; falls back
 * to `CIELO_SOP_ERROR_MESSAGES.tokenRefreshFailed` for all other errors.
 */
export function formatCieloSopRefreshErrorMessage(error: {
  readonly code: string;
  readonly message?: string;
  readonly retryAfterSeconds?: number;
}): string {
  if (error.code === "RATE_LIMITED") {
    const base =
      error.message?.trim() ||
      "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
    if (
      typeof error.retryAfterSeconds === "number" &&
      Number.isFinite(error.retryAfterSeconds) &&
      error.retryAfterSeconds > 0
    ) {
      const waitLabel =
        error.retryAfterSeconds >= 60
          ? `${Math.ceil(error.retryAfterSeconds / 60)} min`
          : `${Math.ceil(error.retryAfterSeconds)} s`;
      return `${base} (Tente novamente em cerca de ${waitLabel} ou utilize o Pix.)`;
    }
    return base;
  }
  return CIELO_SOP_ERROR_MESSAGES.tokenRefreshFailed;
}

export const CIELO_SOP_CSS_CLASSES = Object.freeze({
  holderName: "bp-sop-cardholdername",
  cardNumber: "bp-sop-cardnumber",
  expirationDate: "bp-sop-cardexpirationdate",
  cvv: "bp-sop-cardcvv",
});

export interface CieloSopSuccessPayload {
  readonly PaymentToken?: unknown;
  readonly Brand?: unknown;
}

export interface CieloSopErrorPayload {
  readonly Code?: unknown;
  readonly Text?: unknown;
  readonly Response?: unknown;
}

export interface CieloSopInvalidField {
  readonly Field?: unknown;
  readonly Message?: unknown;
}

export interface CieloSopOptions {
  readonly accessToken: string;
  readonly environment: "sandbox" | "production";
  readonly provider: CieloSopProvider;
  readonly language: "PT";
  readonly cvvrequired: true;
  readonly mod10required: true;
  readonly enableBinQuery: false;
  readonly enableVerifyCard: false;
  readonly enableTokenize: false;
  readonly onSuccess: (payload: CieloSopSuccessPayload) => void;
  readonly onError: (error: CieloSopErrorPayload) => void;
  readonly onInvalid: (fields: readonly CieloSopInvalidField[]) => void;
}

export type CieloSopGlobalFn = (options: CieloSopOptions) => void;

export interface CieloSopWindow extends Window {
  bpSop_silentOrderPost?: CieloSopGlobalFn;
}

export const CIELO_SOP_ERROR_MESSAGES = Object.freeze({
  invalidFields:
    "Confira os dados informados no cartão (nome, número, validade e CVV).",
  invalidCardData:
    "Não foi possível validar os dados do cartão. Confira as informações ou use outro cartão.",
  serviceUnavailable:
    "Serviço de pagamento com cartão temporariamente indisponível. Tente novamente em instantes ou utilize o Pix.",
  stuckAwaitingSettlement:
    "A conexão com o serviço de cartão não foi concluída. Recarregue a página para tentar novamente ou utilize o Pix.",
  tokenRefreshFailed:
    "Não foi possível preparar o pagamento com cartão no momento. Tente novamente ou utilize o Pix.",
  scriptUnavailable:
    "Não foi possível carregar o módulo de pagamento com cartão. Recarregue a página ou utilize o Pix.",
  genericFailure:
    "Não foi possível processar os dados do cartão. Tente novamente ou utilize o Pix.",
});

const HOLDER_NAME_MAX_LENGTH = 64;
const HOLDER_NAME_REGEX = /^[a-zA-Z ]{1,64}$/;
const CARD_NUMBER_DIGITS_REGEX = /^[0-9]{13,19}$/;
const EXPIRATION_INPUT_REGEX = /^(0[1-9]|1[0-2])\s*\/\s*(\d{2}|\d{4})$/;
const CVV_REGEX = /^[0-9]{3,4}$/;
const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{8,256}$/;

/**
 * Normalizes cardholder name to match the script's `/^[a-zA-Z ]{1,64}$/` rule:
 * strips diacritics, replaces characters outside `[A-Za-z ]` (hyphens, apostrophes, etc.)
 * with spaces, collapses whitespace, and truncates to 64 characters.
 * Returns `null` when no valid ASCII letters remain.
 */
export function normalizeCieloHolderName(raw: string): string | null {
  const normalized = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, HOLDER_NAME_MAX_LENGTH)
    .trim();

  if (!normalized || !HOLDER_NAME_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

/**
 * Strips spaces, hyphens, and any non-digit characters from PAN.
 * Returns `null` if the resulting digit count is outside 13..19.
 */
export function normalizeCieloCardNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!CARD_NUMBER_DIGITS_REGEX.test(digits)) {
    return null;
  }
  return digits;
}

/**
 * Normalizes `MM/YY` or `MM/YYYY` into `MM/YYYY` required by the script's
 * `/^(0[1-9]|1[0-2])\/([0-9]{4})$/` rule. Returns `null` on invalid month/format.
 */
export function normalizeCieloExpiration(raw: string): string | null {
  const trimmed = raw.trim();
  const match = EXPIRATION_INPUT_REGEX.exec(trimmed);
  if (!match) {
    return null;
  }
  const month = match[1]!;
  const yearPart = match[2]!;
  const fullYear = yearPart.length === 2 ? `20${yearPart}` : yearPart;
  return `${month}/${fullYear}`;
}

/**
 * Strips non-digits from CVV and verifies 3 or 4 numeric digits.
 */
export function normalizeCieloCvv(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!CVV_REGEX.test(digits)) {
    return null;
  }
  return digits;
}

/**
 * Extracts and validates ONLY the opaque `PaymentToken` from the script's `onSuccess` payload.
 * Returns `null` if missing or malformed so nothing is sent to our server (AC-7).
 */
export function extractValidCieloPaymentToken(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const rawToken = (payload as CieloSopSuccessPayload).PaymentToken;
  if (typeof rawToken !== "string") {
    return null;
  }
  const trimmed = rawToken.trim();
  if (!OPAQUE_TOKEN_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Maps a script `onError` payload to a generic PT-BR customer message by category.
 * NEVER includes, forwards, or logs any message/text returned by the script (AC-5, AC-7).
 */
export function mapCieloSopErrorToMessage(error: unknown): string {
  const rawCode =
    error && typeof error === "object"
      ? (error as CieloSopErrorPayload).Code
      : undefined;
  const code = typeof rawCode === "number" ? rawCode : Number(rawCode);

  if (code === 400) {
    return CIELO_SOP_ERROR_MESSAGES.invalidCardData;
  }
  if (code === 0 || (Number.isFinite(code) && code >= 500)) {
    return CIELO_SOP_ERROR_MESSAGES.serviceUnavailable;
  }
  return CIELO_SOP_ERROR_MESSAGES.genericFailure;
}

/**
 * Builds the exact options object expected by `window.bpSop_silentOrderPost(options)` (AC-6).
 */
export function buildCieloSopOptions(
  config: Pick<CieloSopClientConfig, "environment" | "provider"> & {
    readonly accessToken: string;
  },
  callbacks: {
    readonly onSuccess: (payload: CieloSopSuccessPayload) => void;
    readonly onError: (error: CieloSopErrorPayload) => void;
    readonly onInvalid: (fields: readonly CieloSopInvalidField[]) => void;
  },
): CieloSopOptions {
  return {
    accessToken: config.accessToken,
    environment: config.environment,
    provider: config.provider,
    language: "PT",
    cvvrequired: true,
    mod10required: true,
    enableBinQuery: false,
    enableVerifyCard: false,
    enableTokenize: false,
    onSuccess: callbacks.onSuccess,
    onError: callbacks.onError,
    onInvalid: callbacks.onInvalid,
  };
}
