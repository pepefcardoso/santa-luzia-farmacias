"use server";

import { z } from "zod";
import { consume } from "@/lib/rate-limit";
import { err, isErr, ok } from "@/lib/result";
import { withPublicAction } from "@/modules/identity/commands";
import { PUBLIC_ORDER_ID_REGEX } from "@/modules/orders/dto";
import { resolvePaymentViewerContext } from "@/modules/orders/queries";
import { createPixPayment } from "@/modules/payments/commands";
import type { PaymentStatus } from "@/modules/payments/dto";
import {
  generatePixQrDataUrl,
  getLatestOrderPaymentStatus,
  getPaymentStatus,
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
