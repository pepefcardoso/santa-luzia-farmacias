"use server";

import { z } from "zod";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok } from "@/lib/result";
import { withPublicAction } from "@/modules/identity/commands";
import { PUBLIC_ORDER_ID_REGEX } from "@/modules/orders/dto";
import { resolvePaymentViewerContext } from "@/modules/orders/queries";
import { createPixPayment, startCardPayment } from "@/modules/payments/commands";
import {
  CARD_DECLINED_GENERIC_MESSAGE,
  type PaymentStatus,
} from "@/modules/payments/dto";
import {
  generatePixQrDataUrl,
  getLatestOrderPaymentStatus,
  getPaymentStatus,
  refreshCieloSopAccessTokenForOrder,
} from "@/modules/payments/queries";

const startPixPaymentInputSchema = z.object({
  publicId: z
    .string()
    .trim()
    .regex(PUBLIC_ORDER_ID_REGEX, "Link de pagamento inválido."),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

export interface StartPixPaymentActionDto {
  paymentId: string;
  status: PaymentStatus;
  amountCents: number;
  pixEmv: string;
  qrDataUrl: string;
  pixExpiresAt: string;
  paidAt: string | null;
}

/**
 * Initiates (or resumes) a Pix payment for an `AWAITING_PAYMENT` order (F3b-02).
 * - Enforces `pay` scope via `resolvePaymentViewerContext` (never reads cookies directly).
 * - Rate limited to 5 attempts / 10 min per order (`pay:start_pix:<publicId>`).
 * - Amount is ALWAYS computed from the order total in DB (`createPixPayment`, AC-6).
 * - QR code is rendered locally as an SVG data URI (zero external requests, AC-8).
 */
export const startPixPaymentAction = withPublicAction(
  startPixPaymentInputSchema,
  async ({ input }) => {
    const ctx = await resolvePaymentViewerContext(input.publicId);
    if (!ctx || !ctx.viewer.scopes.includes("pay")) {
      return err({
        code: "NOT_FOUND",
        message: "Link de pagamento indisponível ou expirado.",
      });
    }

    const created = await createPixPayment(
      ctx.actor,
      {
        orderId: ctx.viewer.orderId,
        idempotencyKey: input.idempotencyKey,
      },
      { allowAccessLink: ctx.allowAccessLink },
    );

    if (isErr(created)) {
      if (created.error.code === "PendingPixExists") {
        const latest = await getLatestOrderPaymentStatus(
          ctx.actor,
          ctx.viewer.orderId,
          { allowAccessLink: ctx.allowAccessLink },
        );
        if (!isErr(latest) && latest.value && latest.value.pixEmv) {
          const qrDataUrl = await generatePixQrDataUrl(latest.value.pixEmv);
          return ok<StartPixPaymentActionDto>({
            paymentId: latest.value.paymentId,
            status: latest.value.status,
            amountCents: latest.value.amountCents,
            pixEmv: latest.value.pixEmv,
            qrDataUrl,
            pixExpiresAt: latest.value.pixExpiresAt ?? new Date().toISOString(),
            paidAt: latest.value.paidAt,
          });
        }
      }
      return err({
        code: created.error.code,
        message: created.error.message,
      });
    }

    const payment = created.value;
    if (!payment.pixEmv || !payment.pixExpiresAt) {
      return err({
        code: "INTERNAL_ERROR",
        message: "Não foi possível gerar o código Pix no momento.",
      });
    }

    const qrDataUrl = await generatePixQrDataUrl(payment.pixEmv);

    return ok<StartPixPaymentActionDto>({
      paymentId: payment.id,
      status: payment.status,
      amountCents: payment.amountCents,
      pixEmv: payment.pixEmv,
      qrDataUrl,
      pixExpiresAt: payment.pixExpiresAt,
      paidAt: payment.paidAt,
    });
  },
  {
    rateLimit: {
      key: ({ input }) => `pay:start_pix:${input.publicId}`,
      limit: 5,
      windowSeconds: 600,
    },
  },
);

const pollPixPaymentInputSchema = z.object({
  publicId: z
    .string()
    .trim()
    .regex(PUBLIC_ORDER_ID_REGEX, "Link de pagamento inválido."),
  paymentId: z.uuid("Pagamento inválido."),
});

export interface PollPixPaymentStatusDto {
  paymentId: string;
  status: PaymentStatus;
  amountCents: number;
  pixExpiresAt: string | null;
  paidAt: string | null;
}

/**
 * Polls authoritative payment status from DB via `getPaymentStatus` (F3b-02).
 * - Rate limited to 30 req/min per cookie/customer (`pay:poll:<subject>`).
 * - Enforces order ownership (blocks IDOR between order A and order B, AC-3).
 */
export const pollPixPaymentStatusAction = withPublicAction(
  pollPixPaymentInputSchema,
  async ({ input }) => {
    const ctx = await resolvePaymentViewerContext(input.publicId);
    if (!ctx || ctx.viewer.publicId !== input.publicId) {
      return err({
        code: "NOT_FOUND",
        message: "Link de pagamento indisponível.",
      });
    }

    // Per-cookie/customer rate limit: 30/min (F3b-02 spec)
    const rl = await consume(`pay:poll:${ctx.rateLimitSubject}`, {
      limit: 30,
      windowSeconds: 60,
    });
    if (!rl.allowed) {
      return err({
        code: "RATE_LIMITED",
        message: "Muitas consultas em sequência. Aguarde alguns segundos.",
      });
    }

    const statusRes = await getPaymentStatus(ctx.actor, input.paymentId, {
      allowAccessLink: ctx.allowAccessLink,
    });
    if (isErr(statusRes)) {
      return err({
        code: "NOT_FOUND",
        message: "Pagamento não encontrado.",
      });
    }

    // AC-3: Ensure the payment strictly belongs to the viewer's authorized order
    if (statusRes.value.orderId !== ctx.viewer.orderId) {
      return err({
        code: "NOT_FOUND",
        message: "Pagamento não encontrado.",
      });
    }

    return ok<PollPixPaymentStatusDto>({
      paymentId: statusRes.value.paymentId,
      status: statusRes.value.status,
      amountCents: statusRes.value.amountCents,
      pixExpiresAt: statusRes.value.pixExpiresAt,
      paidAt: statusRes.value.paidAt,
    });
  },
);

/**
 * Strict card payment action schema (F3c-01 AC-2, AC-5, AC-7).
 * Accepts ONLY `publicId`, opaque `token`, `installments`, and client-generated `attemptId`.
 * Rejects any extra fields (PAN, CVV, expiry, holder name, tampered total).
 */
const startCardPaymentActionSchema = z
  .object({
    publicId: z
      .string()
      .trim()
      .regex(PUBLIC_ORDER_ID_REGEX, "Link de pagamento inválido."),
    token: z.string().trim().min(8, "Token de cartão inválido.").max(256),
    installments: z.number().int().min(1).max(12),
    attemptId: z.uuid("Identificador da tentativa inválido."),
  })
  .strict();

export interface StartCardPaymentActionDto {
  outcome: "paid" | "in_review" | "failed" | "locked";
  paymentId: string | null;
  status: PaymentStatus | null;
  amountCents: number | null;
  installments: number | null;
  paidAt: string | null;
  /** Generic customer-facing message (never contains issuer/acquirer code or PII). */
  message: string | null;
  /** Present when locked out after 3 failures in 30 min (never exposes internal count). */
  lockedUntilIso: string | null;
}

/**
 * Initiates a credit card payment for an `AWAITING_PAYMENT` order (F3c-01).
 * - Enforces `pay` scope via `resolvePaymentViewerContext` (never reads cookies directly).
 * - Never receives PAN/CVV/expiry/holder name (strict Zod schema).
 * - Amount and installment eligibility are validated exclusively on the server.
 */
export const startCardPaymentAction = withPublicAction(
  startCardPaymentActionSchema,
  async ({ input }) => {
    const ctx = await resolvePaymentViewerContext(input.publicId);
    if (!ctx || !ctx.viewer.scopes.includes("pay")) {
      return err({
        code: "NOT_FOUND",
        message: "Link de pagamento indisponível ou expirado.",
      });
    }

    const res = await startCardPayment(
      ctx.actor,
      {
        orderId: ctx.viewer.orderId,
        token: input.token,
        installments: input.installments,
        attemptId: input.attemptId,
      },
      { allowAccessLink: ctx.allowAccessLink },
    );

    if (isErr(res)) {
      if (res.error.code === "CardAttemptsLocked") {
        return ok<StartCardPaymentActionDto>({
          outcome: "locked",
          paymentId: null,
          status: null,
          amountCents: null,
          installments: null,
          paidAt: null,
          message: res.error.message,
          lockedUntilIso: res.error.retryAfterIso ?? null,
        });
      }
      return err({
        code: res.error.code,
        message: res.error.message,
      });
    }

    const { payment, customerMessage, lockedUntilIso } = res.value;

    if (payment.status === "PAID") {
      return ok<StartCardPaymentActionDto>({
        outcome: "paid",
        paymentId: payment.id,
        status: payment.status,
        amountCents: payment.amountCents,
        installments: payment.installments,
        paidAt: payment.paidAt,
        message: null,
        lockedUntilIso: null,
      });
    }

    if (payment.status === "IN_REVIEW") {
      return ok<StartCardPaymentActionDto>({
        outcome: "in_review",
        paymentId: payment.id,
        status: payment.status,
        amountCents: payment.amountCents,
        installments: payment.installments,
        paidAt: null,
        message: null,
        lockedUntilIso: null,
      });
    }

    return ok<StartCardPaymentActionDto>({
      outcome: lockedUntilIso ? "locked" : "failed",
      paymentId: payment.id,
      status: payment.status,
      amountCents: payment.amountCents,
      installments: payment.installments,
      paidAt: null,
      message: customerMessage ?? CARD_DECLINED_GENERIC_MESSAGE,
      lockedUntilIso,
    });
  },
  {
    rateLimit: {
      key: ({ input }) => `pay:start_card:${input.publicId}`,
      limit: 10,
      windowSeconds: 600,
    },
  },
);

const refreshCieloSopAccessTokenInputSchema = z
  .object({
    publicId: z
      .string()
      .trim()
      .regex(PUBLIC_ORDER_ID_REGEX, "Link de pagamento inválido."),
  })
  .strict();

export interface RefreshCieloSopAccessTokenActionDto {
  outcome: "issued" | "locked";
  accessToken: string | null;
  accessTokenTtlSeconds: number | null;
  lockedUntilIso: string | null;
  message: string | null;
}

/**
 * Re-issues a single-use Cielo Silent Order Post `AccessToken` for an `AWAITING_PAYMENT` order (REV-1, FIX-B, FIX-C).
 * - Server-only issuance (never exposes MerchantKey, ClientSecret, or OAuth access_token).
 * - Identical `NOT_FOUND` response for non-existent, unauthorized, non-payable, or disabled `publicId` (IDOR).
 * - Enforces per-order (`10 / 10 min`) AND per-order+IP (`10 / 10 min`) rate limits ONLY after validating
 *   that the order exists and is payable (so non-existent `publicId` never creates rows in `rate_limit`).
 */
export const refreshCieloSopAccessTokenAction = withPublicAction(
  refreshCieloSopAccessTokenInputSchema,
  async ({ input }) => {
    const ctx = await resolvePaymentViewerContext(input.publicId);
    if (!ctx || !ctx.viewer.scopes.includes("pay")) {
      return err({
        code: "NOT_FOUND",
        message: "Link de pagamento indisponível ou expirado.",
      });
    }

    const res = await refreshCieloSopAccessTokenForOrder(
      ctx.actor,
      ctx.viewer.orderId,
      {
        allowAccessLink: ctx.allowAccessLink,
        clientIp: ctx.rateLimitSubject,
      },
    );

    if (isErr(res)) {
      if (res.error.code === "CardAttemptsLocked") {
        return ok<RefreshCieloSopAccessTokenActionDto>({
          outcome: "locked",
          accessToken: null,
          accessTokenTtlSeconds: null,
          lockedUntilIso: res.error.retryAfterIso ?? null,
          message: res.error.message,
        });
      }
      if (res.error.code === "RateLimited") {
        return err({
          code: "RATE_LIMITED",
          message: res.error.message,
          retryAfterSeconds: res.error.retryAfterSeconds,
        });
      }
      if (
        res.error.code === "NotFound" ||
        res.error.code === "Forbidden" ||
        res.error.code === "InvalidState" ||
        res.error.code === "PaymentMethodDisabled"
      ) {
        return err({
          code: "NOT_FOUND",
          message: "Link de pagamento indisponível ou expirado.",
        });
      }
      return err({
        code: res.error.code,
        message: res.error.message,
      });
    }

    return ok<RefreshCieloSopAccessTokenActionDto>({
      outcome: "issued",
      accessToken: res.value.accessToken,
      accessTokenTtlSeconds: res.value.accessTokenTtlSeconds,
      lockedUntilIso: null,
      message: null,
    });
  },
);
