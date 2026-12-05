import "server-only";
import type { Logger } from "pino";
import type { DbExecutor } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { cents, formatBrl } from "@/lib/money";
import { err, isErr, ok, type Result } from "@/lib/result";
import { defaultJobQueue } from "@/modules/jobs/commands";
import type { JobQueue } from "@/modules/jobs/dto";
import {
  ORDER_EMAIL_JOB_NAME,
  orderEmailJobPayloadSchema,
  sendEmailInputSchema,
  type EmailTemplateName,
  type OrderEmailTemplateName,
  type SendEmailError,
  type SendEmailInput,
  type SendEmailSuccess,
} from "./dto";
import { parseMailEnv } from "./env";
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
    orderEmailJobPayloadSchema,
    async () => {
      throw new Error("ORDER_EMAIL_HANDLER_NOT_WIRED");
    },
    { timeoutMs: 30_000 },
  );
  registeredEmailQueues.add(queue);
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
      dedupeKey: `email:${input.template}:${input.orderId}:${revision}`,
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
  totalCents: number;
  pickupHoldHours: number;
  reasonLabel: string | null;
}

export interface OrderEmailHandlerDeps {
  loadOrderEmailContext: (
    orderId: string,
  ) => Promise<OrderEmailHandlerContext | null>;
  mintViewToken: (
    orderId: string,
    label: string,
  ) => Promise<{ rawToken: string }>;
  getLegalFooterText: () => Promise<string>;
  getUnitNotifyEmails: (unitId: string) => Promise<string[]>;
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
    orderEmailJobPayloadSchema,
    async (payload) => {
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

      if (
        payload.template === "order.staff_new" ||
        payload.template === "order.sla_breach" ||
        payload.template === "order.pickup_hold_paid_alert"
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
                actionPath: `/admin/pedidos/${encodeURIComponent(ctx.number)}`,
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

      // Customer templates: mint a fresh `view` token at send time (NEVER stored in job.data or logged)
      const minted = await deps.mintViewToken(
        ctx.orderId,
        `email:${payload.template}`,
      );
      const actionPath = `/acesso/${minted.rawToken}`;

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
