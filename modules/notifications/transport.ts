import "server-only";
import { randomUUID } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import type { EmailMessage, EmailTransport, SendEmailSuccess } from "./dto";
import type { MailConfig } from "./env";

export type { EmailTransport } from "./dto";

const LOCAL_SMTP_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function isLocalSmtpHost(host: string): boolean {
  return LOCAL_SMTP_HOSTS.has(host.trim().toLowerCase());
}

export function buildSmtpTransportOptions(
  config: Pick<
    MailConfig,
    "smtpHost" | "smtpPort" | "smtpSecure" | "smtpUser" | "smtpPass"
  >,
) {
  const requireTLS = !config.smtpSecure && !isLocalSmtpHost(config.smtpHost);

  return {
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    requireTLS,
    auth:
      config.smtpUser && config.smtpPass
        ? { user: config.smtpUser, pass: config.smtpPass }
        : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 10_000,
  };
}

export class SmtpTransport implements EmailTransport {
  private readonly transporter: Transporter;

  constructor(
    config: Pick<
      MailConfig,
      "smtpHost" | "smtpPort" | "smtpSecure" | "smtpUser" | "smtpPass"
    >,
  ) {
    this.transporter = nodemailer.createTransport(
      buildSmtpTransportOptions(config),
    );
  }

  async send(message: EmailMessage): Promise<SendEmailSuccess> {
    const info = await this.transporter.sendMail({
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    return { messageId: info.messageId };
  }
}

export class MemoryTransport implements EmailTransport {
  readonly sent: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<SendEmailSuccess> {
    this.sent.push(message);
    return { messageId: `memory-${randomUUID()}` };
  }

  clear(): void {
    this.sent.length = 0;
  }
}

export function createTransportFromConfig(config: MailConfig): EmailTransport {
  if (config.transport === "memory") {
    return new MemoryTransport();
  }
  return new SmtpTransport(config);
}
