import "server-only";
import { and, count, eq, inArray } from "drizzle-orm";
import type { Logger } from "pino";
import { recordAudit } from "@/lib/db/audit";
import { getDb, type AppDatabase } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { cents, formatBrl } from "@/lib/money";
import { consume, type RateLimitOptions } from "@/lib/rate-limit";
import { err, isErr, ok, type Result } from "@/lib/result";
import { formatDateTimeBr, systemClock, type Clock } from "@/lib/time";
import { formatDeliverySlotLabel } from "@/modules/fulfillment/dto";
import type { Actor } from "@/modules/identity/queries";
import { defaultJobQueue } from "@/modules/jobs/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import {
  buildNewOrderPushPayload,
  emailJobPayloadSchema,
  MAX_PUSH_SUBSCRIPTIONS_PER_STAFF,
  ORDER_EMAIL_JOB_NAME,
  ORDER_PUSH_JOB_NAME,
  orderPushJobPayloadSchema,
  pushSubscriptionInputSchema,
  selectSubscriptionsToEvict,
  sendEmailInputSchema,
  unsubscribePushInputSchema,
  type EmailTemplateName,
  type OrderEmailTemplateName,
  type PrivacyEmailTemplateName,
  type PushSubscriptionInput,
  type SendEmailError,
  type SendEmailInput,
  type SendEmailSuccess,
  type UnsubscribePushInput,
} from "./dto";
import { parseMailEnv, parseVapidEnv } from "./env";
import {
  getPushErrorStatusCode,
  isSubscriptionGoneError,
  webPushTransport,
  type PushTransport,
} from "./push";
import { pushSubscription } from "./schema";
import { renderEmailTemplate } from "./templates";
import {
  createTransportFromConfig,
  type EmailTransport,
} from "./transport";

export interface SendEmailDeps {
  transport?: EmailTransport;
  from?: string;
  baseUrl?: string;
  logger?: Logger;
}

const EMAIL_VALUE_REGEX = /[^\s@<>]+(?:@|%40)[^\s@<>]+\.[^\s@<>]+/gi;

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(EMAIL_VALUE_REGEX, "[REDACTED_EMAIL]");
}

function extractErrorCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return undefined;
}

export async function sendEmail<T extends EmailTemplateName>(
  input: SendEmailInput<T>,
  deps?: SendEmailDeps,
): Promise<Result<SendEmailSuccess, SendEmailError>> {
  const log = deps?.logger ?? defaultLogger;

  const parsed = sendEmailInputSchema.safeParse(input);
  if (!parsed.success) {
    return err({
      code: "INVALID_INPUT",
      message: "Invalid email payload",
    });
  }

  let transport = deps?.transport;
  let from = deps?.from;

  if (!transport || !from) {
    try {
      const config = parseMailEnv();
      transport = transport ?? createTransportFromConfig(config);
      from = from ?? config.from;
    } catch (configError) {
      log.error(
        {
          template: parsed.data.template,
          reason: sanitizeErrorMessage(configError),
        },
        "Email configuration invalid",
      );
      return err({
        code: "CONFIG_ERROR",
        message: "Email transport configuration is invalid",
      });
    }
  }

  if (/[\r\n]/.test(from)) {
    return err({
      code: "CONFIG_ERROR",
      message: "Invalid sender header",
    });
  }

  let rendered;
  try {
    rendered = renderEmailTemplate(parsed.data.template, parsed.data.data, {
      baseUrl: deps?.baseUrl,
    });
  } catch (renderError) {
    log.error(
      {
        template: parsed.data.template,
        reason: sanitizeErrorMessage(renderError),
      },
      "Email template rendering failed",
    );
    return err({
      code: "INVALID_INPUT",
      message: "Failed to render email template",
    });
  }

  if (/[\r\n]/.test(rendered.subject)) {
    return err({
      code: "INVALID_INPUT",
      message: "Invalid email subject header",
    });
  }

  try {
    const result = await transport.send({
      to: parsed.data.to,
      from,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });

    log.info(
      {
        template: parsed.data.template,
        messageId: result.messageId,
      },
      "Transactional email sent",
    );

    return ok(result);
  } catch (deliveryError) {
    log.error(
      {
        template: parsed.data.template,
        errorCode: extractErrorCode(deliveryError),
        reason: sanitizeErrorMessage(deliveryError),
      },
      "Transactional email delivery failed",
    );

    return err({
      code: "DELIVERY_FAILED",
      message: "Failed to deliver transactional email",
    });
  }
}

// Track queues that already have `notifications.send_email` registered (schema stub or real handler)
// so we never run top-level side effects during module initialization.
const registeredEmailQueues = new WeakSet<JobQueue>();

function ensureOrderEmailSchemaRegistered(queue: JobQueue): void {
  if (registeredEmailQueues.has(queue)) {
    return;
  }
  queue.registerHandler(
    ORDER_EMAIL_JOB_NAME,
    emailJobPayloadSchema,
    async () => {
      throw new Error("ORDER_EMAIL_HANDLER_NOT_WIRED");
    },
    { timeoutMs: 30_000 },
  );
  registeredEmailQueues.add(queue);
}

/**
 * Enqueues a privacy LGPD e-mail on the Postgres job queue inside the caller's
 * transaction (F3a-07). Payload contains ONLY `privacyRequestId` and template name —
 * zero PII and zero tokens (ADR-010, ADR-012).
 */
export async function enqueuePrivacyEmail(
  exec: DbExecutor,
  input: {
    template: PrivacyEmailTemplateName;
    privacyRequestId: string;
  },
  queue: JobQueue = defaultJobQueue,
): Promise<{ id: string | null; deduped: boolean }> {
  ensureOrderEmailSchemaRegistered(queue);
  return queue.enqueue(
    exec,
    ORDER_EMAIL_JOB_NAME,
    {
      template: input.template,
      privacyRequestId: input.privacyRequestId,
    },
    {
      dedupeKey: `email:${input.template}:${input.privacyRequestId}`,
      maxAttempts: 6,
    },
  );
}

/**
 * Enqueues an order transactional e-mail on the Postgres job queue inside the caller's
 * transaction (F3a-02 AC-6, AC-15). Payload contains ONLY IDs and template name — zero PII or tokens.
 */
export async function enqueueOrderEmail(
  exec: DbExecutor,
  input: {
    template: OrderEmailTemplateName;
    orderId: string;
    revision?: number;
    dedupeKey?: string;
  },
  queue: JobQueue = defaultJobQueue,
): Promise<{ id: string | null; deduped: boolean }> {
  ensureOrderEmailSchemaRegistered(queue);
  const revision = input.revision ?? 0;
  return queue.enqueue(
    exec,
    ORDER_EMAIL_JOB_NAME,
    {
      template: input.template,
      orderId: input.orderId,
      revision,
    },
    {
      dedupeKey:
        input.dedupeKey ?? `email:${input.template}:${input.orderId}:${revision}`,
      maxAttempts: 6,
    },
  );
}

export interface OrderEmailHandlerContext {
  orderId: string;
  number: string;
  publicId: string;
  unitId: string;
  unitName: string;
  unitPhone: string;
  contactName: string;
  contactEmail: string;
  fulfillmentType?: "pickup" | "delivery";
  shippingCents?: number;
  totalCents: number;
  deliveryAddressMasked?: string | null;
  deliverySlotStart?: string | null;
  deliverySlotEnd?: string | null;
  pickupHoldHours: number;
  expiresAt?: string | null;
  reasonLabel: string | null;
}

export interface PrivacyEmailHandlerContext {
  privacyRequestId: string;
  contactEmail: string;
  type: "export" | "erasure";
  status: "pending_verification" | "open" | "in_progress" | "done" | "rejected";
}

export interface OrderEmailHandlerDeps {
  loadOrderEmailContext: (
    orderId: string,
  ) => Promise<OrderEmailHandlerContext | null>;
  mintViewToken: (
    orderId: string,
    label: string,
  ) => Promise<{ rawToken: string }>;
  mintPayToken?: (
    orderId: string,
    label: string,
  ) => Promise<{ rawToken: string }>;
  getLegalFooterText: () => Promise<string>;
  getUnitNotifyEmails: (unitId: string) => Promise<string[]>;
  loadPrivacyEmailContext?: (
    privacyRequestId: string,
  ) => Promise<PrivacyEmailHandlerContext | null>;
  mintPrivacyVerifyToken?: (
    privacyRequestId: string,
  ) => Promise<{ rawToken: string; expiresInHours: number } | null>;
  sendEmailDeps?: SendEmailDeps;
  logger?: Logger;
}

/**
 * Registers the `notifications.send_email` job handler with injected cross-module
 * callbacks (wired in `app/_composition/jobs.ts` so `notifications` never imports `orders`).
 * Loads order data and mints any access token strictly at send time (ADR-010, F3a-02 AC-1).
 */
export function registerOrderEmailJobHandler(
  queue: JobQueue,
  deps: OrderEmailHandlerDeps,
): void {
  const log = deps.logger ?? defaultLogger;
  registeredEmailQueues.add(queue);

  queue.registerHandler(
    ORDER_EMAIL_JOB_NAME,
    emailJobPayloadSchema,
    async (payload) => {
      if ("privacyRequestId" in payload) {
        if (!deps.loadPrivacyEmailContext) {
          log.warn(
            {
              privacyRequestId: payload.privacyRequestId,
              template: payload.template,
            },
            "Privacy email context loader not configured; skipping",
          );
          return;
        }

        const pCtx = await deps.loadPrivacyEmailContext(
          payload.privacyRequestId,
        );
        if (!pCtx) {
          log.warn(
            {
              privacyRequestId: payload.privacyRequestId,
              template: payload.template,
            },
            "Privacy request not found while sending email; skipping",
          );
          return;
        }

        // Skip if contact email was already pseudonymized (e.g. erasure completed)
        if (!pCtx.contactEmail.includes("@") || pCtx.contactEmail.startsWith("hmac:")) {
          return;
        }

        const legalFooter = await deps.getLegalFooterText();
        const requestTypeLabel =
          pCtx.type === "export"
            ? "exportação"
            : "exclusão/anonimização";

        if (payload.template === "privacy.verify_request") {
          if (pCtx.status !== "pending_verification" || !deps.mintPrivacyVerifyToken) {
            return;
          }
          const minted = await deps.mintPrivacyVerifyToken(
            pCtx.privacyRequestId,
          );
          if (!minted) {
            return;
          }
          const sent = await sendEmail(
            {
              to: pCtx.contactEmail,
              template: "privacy.verify_request",
              data: {
                requestTypeLabel,
                actionPath: `/privacidade/solicitacao/confirmar/${minted.rawToken}`,
                expiresInHours: minted.expiresInHours,
                legalFooter,
              },
            },
            deps.sendEmailDeps,
          );
          if (isErr(sent)) {
            throw new Error(sent.error.code);
          }
          return;
        }

        const sent = await sendEmail(
          {
            to: pCtx.contactEmail,
            template: "privacy.request_done",
            data: {
              requestTypeLabel,
              actionPath: "/privacidade",
              legalFooter,
            },
          },
          deps.sendEmailDeps,
        );
        if (isErr(sent)) {
          throw new Error(sent.error.code);
        }
        return;
      }

      const ctx = await deps.loadOrderEmailContext(payload.orderId);
      if (!ctx) {
        log.warn(
          { orderId: payload.orderId, template: payload.template },
          "Order not found while sending transactional email; skipping",
        );
        return;
      }

      const legalFooter = await deps.getLegalFooterText();
      const totalBrl = formatBrl(cents(ctx.totalCents));
      const deliveryEmailFields =
        ctx.fulfillmentType === "delivery"
          ? {
              fulfillmentType: "delivery" as const,
              ...(typeof ctx.shippingCents === "number"
                ? {
                    shippingBrl:
                      ctx.shippingCents === 0
                        ? "Grátis"
                        : formatBrl(cents(ctx.shippingCents)),
                  }
                : {}),
              ...(ctx.deliveryAddressMasked
                ? { deliveryAddressMasked: ctx.deliveryAddressMasked }
                : {}),
              ...(ctx.deliverySlotStart && ctx.deliverySlotEnd
                ? {
                    deliverySlotLabel: formatDeliverySlotLabel(
                      ctx.deliverySlotStart,
                      ctx.deliverySlotEnd,
                    ),
                  }
                : {}),
            }
          : ctx.fulfillmentType === "pickup"
            ? { fulfillmentType: "pickup" as const }
            : {};

      if (
        payload.template === "order.staff_new" ||
        payload.template === "order.sla_warning" ||
        payload.template === "order.sla_breach" ||
        payload.template === "order.pickup_hold_paid_alert" ||
        payload.template === "order.payment_divergence_alert" ||
        payload.template === "order.refund_failed_alert"
      ) {
        const recipients = await deps.getUnitNotifyEmails(ctx.unitId);
        if (recipients.length === 0) {
          log.warn(
            {
              orderId: ctx.orderId,
              unitId: ctx.unitId,
              template: payload.template,
            },
            "orders.notifyEmails is empty for unit; skipping internal order email",
          );
          return;
        }

        const internalActionPath =
          payload.template === "order.refund_failed_alert"
            ? "/admin/pagamentos/pendencias"
            : `/admin/pedidos/${encodeURIComponent(ctx.number)}`;

        for (const recipient of recipients) {
          const sent = await sendEmail(
            {
              to: recipient,
              template: payload.template,
              data: {
                contactName: ctx.unitName,
                orderNumber: ctx.number,
                totalBrl,
                unitName: ctx.unitName,
                unitPhone: ctx.unitPhone,
                pickupHoldHours: ctx.pickupHoldHours,
                ...deliveryEmailFields,
                actionPath: internalActionPath,
                legalFooter,
              },
            },
            deps.sendEmailDeps,
          );
          if (isErr(sent)) {
            throw new Error(sent.error.code);
          }
        }
        return;
      }

      // Customer templates: mint a fresh token at send time (NEVER stored in job.data or logged)
      const isPaymentLink = payload.template === "order.payment_link";
      const minted = isPaymentLink
        ? await (deps.mintPayToken
            ? deps.mintPayToken(ctx.orderId, `email:${payload.template}`)
            : deps.mintViewToken(ctx.orderId, `email:${payload.template}`))
        : await deps.mintViewToken(ctx.orderId, `email:${payload.template}`);
      const actionPath = `/acesso/${minted.rawToken}`;
      const paymentLinkDeadline =
        isPaymentLink && ctx.expiresAt
          ? formatDateTimeBr(new Date(ctx.expiresAt))
          : undefined;

      const sent = await sendEmail(
        {
          to: ctx.contactEmail,
          template: payload.template,
          data: {
            contactName: ctx.contactName,
            orderNumber: ctx.number,
            totalBrl,
            unitName: ctx.unitName,
            unitPhone: ctx.unitPhone,
            pickupHoldHours: ctx.pickupHoldHours,
            ...deliveryEmailFields,
            ...(paymentLinkDeadline ? { paymentLinkDeadline } : {}),
            ...(ctx.reasonLabel ? { reasonLabel: ctx.reasonLabel } : {}),
            actionPath,
            legalFooter,
          },
        },
        deps.sendEmailDeps,
      );

      if (isErr(sent)) {
        throw new Error(sent.error.code);
      }
    },
    { timeoutMs: 30_000 },
  );
}

// ---------------------------------------------------------------------------
// Optional Staff Web Push (F3a-08)
// ---------------------------------------------------------------------------

export interface PushCommandError {
  code: "Forbidden" | "ValidationError" | "NotConfigured";
  message: string;
}

export interface SubscribePushSuccess {
  activeSubscriptionsCount: number;
  message: string;
}

export interface UnsubscribePushSuccess {
  removedCount: number;
  activeSubscriptionsCount: number;
  message: string;
}

export interface PushSubscriptionCommandDeps {
  db?: AppDatabase;
  clock?: Clock;
  env?: Record<string, string | undefined>;
}

/**
 * Registers or updates a browser Web Push subscription for the authenticated staff member (F3a-08).
 * - Upserts by `endpoint` (HTTPS validated via Zod).
 * - Enforces a maximum of 5 subscriptions per staff member by evicting the oldest entries.
 * - Records `audit_log` strictly without endpoint/p256dh/auth secrets.
 */
export async function subscribePush(
  actor: Actor,
  rawInput: PushSubscriptionInput,
  deps?: PushSubscriptionCommandDeps,
): Promise<Result<SubscribePushSuccess, PushCommandError>> {
  if (actor.realm !== "staff") {
    return err({
      code: "Forbidden",
      message: "Apenas membros da equipe podem ativar alertas push.",
    });
  }

  const vapid = parseVapidEnv(deps?.env);
  if (!vapid) {
    return err({
      code: "NotConfigured",
      message: "Alertas push não estão configurados neste ambiente.",
    });
  }

  const parsed = pushSubscriptionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados da assinatura push inválidos.",
    });
  }

  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const now = clock.now();

  const { activeSubscriptionsCount } = await db.transaction(async (tx) => {
    const [upserted] = await tx
      .insert(pushSubscription)
      .values({
        staffId: actor.id,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: pushSubscription.endpoint,
        set: {
          staffId: actor.id,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
          createdAt: now,
        },
      })
      .returning({ id: pushSubscription.id });

    const allRows = await tx
      .select({
        id: pushSubscription.id,
        createdAt: pushSubscription.createdAt,
      })
      .from(pushSubscription)
      .where(eq(pushSubscription.staffId, actor.id));

    const toEvict = selectSubscriptionsToEvict(
      allRows,
      MAX_PUSH_SUBSCRIPTIONS_PER_STAFF,
    );
    if (toEvict.length > 0) {
      await tx
        .delete(pushSubscription)
        .where(
          and(
            eq(pushSubscription.staffId, actor.id),
            inArray(pushSubscription.id, toEvict),
          ),
        );
    }

    const activeCount = allRows.length - toEvict.length;

    await recordAudit(tx, {
      actor: { id: actor.id, role: actor.role },
      action: "notifications.push_subscribed",
      entityType: "push_subscription",
      entityId: upserted?.id ?? null,
      payload: {
        activeCount,
        evictedCount: toEvict.length,
      },
    });

    return { activeSubscriptionsCount: activeCount };
  });

  return ok({
    activeSubscriptionsCount,
    message: "Alertas push ativados neste dispositivo.",
  });
}

/**
 * Removes a specific push subscription (by endpoint) or all subscriptions owned by the
 * authenticated staff member (F3a-08 AC-5).
 * Records `audit_log` strictly without endpoint/p256dh/auth secrets.
 */
export async function unsubscribePush(
  actor: Actor,
  rawInput: UnsubscribePushInput = {},
  deps?: PushSubscriptionCommandDeps,
): Promise<Result<UnsubscribePushSuccess, PushCommandError>> {
  if (actor.realm !== "staff") {
    return err({
      code: "Forbidden",
      message: "Apenas membros da equipe podem desativar alertas push.",
    });
  }

  const parsed = unsubscribePushInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return err({
      code: "ValidationError",
      message:
        parsed.error.issues[0]?.message ?? "Dados para desativação inválidos.",
    });
  }

  const db = deps?.db ?? getDb();

  const { removedCount, activeSubscriptionsCount } = await db.transaction(
    async (tx) => {
      const deleted = parsed.data.endpoint
        ? await tx
            .delete(pushSubscription)
            .where(
              and(
                eq(pushSubscription.staffId, actor.id),
                eq(pushSubscription.endpoint, parsed.data.endpoint),
              ),
            )
            .returning({ id: pushSubscription.id })
        : await tx
            .delete(pushSubscription)
            .where(eq(pushSubscription.staffId, actor.id))
            .returning({ id: pushSubscription.id });

      const [remaining] = await tx
        .select({ total: count() })
        .from(pushSubscription)
        .where(eq(pushSubscription.staffId, actor.id));

      const remainingCount = Number(remaining?.total ?? 0);

      await recordAudit(tx, {
        actor: { id: actor.id, role: actor.role },
        action: "notifications.push_unsubscribed",
        entityType: "push_subscription",
        payload: {
          removedCount: deleted.length,
          scope: parsed.data.endpoint ? "single" : "all",
        },
      });

      return {
        removedCount: deleted.length,
        activeSubscriptionsCount: remainingCount,
      };
    },
  );

  return ok({
    removedCount,
    activeSubscriptionsCount,
    message: "Alertas push desativados.",
  });
}

const registeredPushQueues = new WeakSet<JobQueue>();

function ensureOrderPushSchemaRegistered(queue: JobQueue): void {
  if (registeredPushQueues.has(queue)) {
    return;
  }
  queue.registerHandler(
    ORDER_PUSH_JOB_NAME,
    orderPushJobPayloadSchema,
    async () => {
      throw new Error("ORDER_PUSH_HANDLER_NOT_WIRED");
    },
    { timeoutMs: 30_000 },
  );
  registeredPushQueues.add(queue);
}

/**
 * Enqueues a `notifications.send_push` job inside the caller's transaction (F3a-08).
 * Payload contains ONLY `orderId` and `unitId` — zero PII, zero endpoints, zero keys.
 */
export async function enqueueOrderPush(
  exec: DbExecutor,
  input: {
    orderId: string;
    unitId: string;
    dedupeKey?: string;
  },
  queue: JobQueue = defaultJobQueue,
): Promise<{ id: string | null; deduped: boolean }> {
  ensureOrderPushSchemaRegistered(queue);
  return queue.enqueue(
    exec,
    ORDER_PUSH_JOB_NAME,
    {
      orderId: input.orderId,
      unitId: input.unitId,
    },
    {
      dedupeKey: input.dedupeKey ?? `push:order.created:${input.orderId}`,
      maxAttempts: 5,
    },
  );
}

export interface OrderPushHandlerContext {
  orderId: string;
  number: string;
  unitId: string;
  unitName: string;
}

export interface OrderPushHandlerDeps {
  loadOrderPushContext: (
    orderId: string,
  ) => Promise<OrderPushHandlerContext | null>;
  resolveUnitStaffIds: (unitId: string) => Promise<string[]>;
  db?: DbExecutor;
  transport?: PushTransport;
  env?: Record<string, string | undefined>;
  rateLimit?: RateLimitOptions;
  logger?: Logger;
}

const DEFAULT_PUSH_RATE_LIMIT: RateLimitOptions = {
  limit: 10,
  windowSeconds: 60,
};

/**
 * Registers the `notifications.send_push` job handler (F3a-08).
 * - When VAPID env vars are not configured, becomes a clean no-op without error (AC-4).
 * - Resolves eligible active staff for the order's unit (AC-1).
 * - Sends PII-free payload (`Novo pedido <número>` + unit name) (AC-2).
 * - Deletes expired subscriptions returning HTTP 404 or 410 (AC-3).
 * - Isolates per-subscription failures and rate-limits per subscription ID.
 * - Throws on transient failures so the job queue retries with backoff.
 */
export function registerOrderPushJobHandler(
  queue: JobQueue,
  deps: OrderPushHandlerDeps,
): void {
  const log = deps.logger ?? defaultLogger;
  const transport = deps.transport ?? webPushTransport;
  const rateLimitOpts = deps.rateLimit ?? DEFAULT_PUSH_RATE_LIMIT;
  registeredPushQueues.add(queue);

  queue.registerHandler(
    ORDER_PUSH_JOB_NAME,
    orderPushJobPayloadSchema,
    async (payload, ctx) => {
      const vapid = parseVapidEnv(deps.env);
      if (!vapid) {
        log.debug(
          { orderId: payload.orderId },
          "VAPID not configured; skipping staff push notification",
        );
        return;
      }

      const orderCtx = await deps.loadOrderPushContext(payload.orderId);
      if (!orderCtx) {
        log.warn(
          { orderId: payload.orderId },
          "Order not found while sending push notification; skipping",
        );
        return;
      }

      const staffIds = await deps.resolveUnitStaffIds(orderCtx.unitId);
      if (staffIds.length === 0) {
        return;
      }

      const db = deps.db ?? getDb();
      const subscriptions = await db
        .select({
          id: pushSubscription.id,
          staffId: pushSubscription.staffId,
          endpoint: pushSubscription.endpoint,
          p256dh: pushSubscription.p256dh,
          auth: pushSubscription.auth,
        })
        .from(pushSubscription)
        .where(inArray(pushSubscription.staffId, staffIds));

      if (subscriptions.length === 0) {
        return;
      }

      const pushPayload = buildNewOrderPushPayload({
        orderNumber: orderCtx.number,
        unitName: orderCtx.unitName,
      });
      const serializedPayload = JSON.stringify(pushPayload);

      let transientFailures = 0;

      for (const sub of subscriptions) {
        const rl = await consume(`push:sub:${sub.id}`, rateLimitOpts, {
          db,
          clock: ctx.clock,
        });
        if (!rl.allowed) {
          log.warn(
            {
              orderId: orderCtx.orderId,
              subscriptionId: sub.id,
            },
            "Push notification skipped due to per-subscription rate limit",
          );
          continue;
        }

        try {
          await transport.send(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            serializedPayload,
            vapid,
          );
        } catch (sendError) {
          const statusCode = getPushErrorStatusCode(sendError);
          if (isSubscriptionGoneError(sendError)) {
            await db
              .delete(pushSubscription)
              .where(eq(pushSubscription.id, sub.id));
            log.info(
              {
                orderId: orderCtx.orderId,
                subscriptionId: sub.id,
                statusCode,
              },
              "Removed expired push subscription (404/410)",
            );
            continue;
          }

          transientFailures += 1;
          log.warn(
            {
              orderId: orderCtx.orderId,
              subscriptionId: sub.id,
              statusCode,
            },
            "Transient failure delivering push notification to subscription",
          );
        }
      }

      if (transientFailures > 0) {
        throw new Error("PUSH_DELIVERY_TRANSIENT_FAILURE");
      }
    },
    { timeoutMs: 30_000 },
  );
}

export type { PushTransport };
