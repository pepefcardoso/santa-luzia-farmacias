import "server-only";
import type { Logger } from "pino";
import { logger as defaultLogger } from "@/lib/logger";
import { err, ok, type Result } from "@/lib/result";
import {
  sendEmailInputSchema,
  type EmailTemplateName,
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
