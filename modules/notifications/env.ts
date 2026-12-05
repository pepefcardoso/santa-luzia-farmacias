import "server-only";
import { z } from "zod";
import { parseRequiredEnv } from "@/lib/env";

const booleanStringSchema = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

export const mailEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    MAIL_TRANSPORT: z.enum(["smtp", "memory"]).default("smtp"),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    SMTP_SECURE: booleanStringSchema,
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASS: z.string().min(1).optional(),
    MAIL_FROM: z.string().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    // F1-02 AC-5: memory transport is strictly forbidden in production
    if (data.NODE_ENV === "production" && data.MAIL_TRANSPORT === "memory") {
      ctx.addIssue({
        code: "custom",
        path: ["MAIL_TRANSPORT"],
        message: "MAIL_TRANSPORT=memory is forbidden when NODE_ENV=production",
      });
    }

    if (data.NODE_ENV === "production" && data.MAIL_TRANSPORT === "smtp") {
      if (!data.SMTP_HOST) {
        ctx.addIssue({
          code: "custom",
          path: ["SMTP_HOST"],
          message: "SMTP_HOST is required in production",
        });
      }
      if (!data.MAIL_FROM) {
        ctx.addIssue({
          code: "custom",
          path: ["MAIL_FROM"],
          message: "MAIL_FROM is required in production",
        });
      }
    }
  });

export interface MailConfig {
  transport: "smtp" | "memory";
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser?: string;
  smtpPass?: string;
  from: string;
}

/**
 * Validates mail/SMTP environment variables lazily (at send time, never at boot/import).
 */
export function parseMailEnv(
  source?: Record<string, string | undefined>,
): MailConfig {
  const parsed = parseRequiredEnv(mailEnvSchema, source);

  return {
    transport: parsed.MAIL_TRANSPORT,
    smtpHost: parsed.SMTP_HOST ?? "127.0.0.1",
    smtpPort: parsed.SMTP_PORT,
    smtpSecure: parsed.SMTP_SECURE,
    smtpUser: parsed.SMTP_USER,
    smtpPass: parsed.SMTP_PASS,
    from:
      parsed.MAIL_FROM ??
      "Santa Luzia Farmácias <nao-responda@localhost.localdomain>",
  };
}

const URL_SAFE_BASE64_REGEX = /^[A-Za-z0-9_-]+$/;
const NO_CRLF_REGEX = /^[^\r\n]+$/;

function decodeBase64UrlLength(value: string): number {
  if (!URL_SAFE_BASE64_REGEX.test(value)) return -1;
  try {
    return Buffer.from(value, "base64url").length;
  } catch {
    return -1;
  }
}

export const vapidEnvSchema = z.object({
  VAPID_PUBLIC_KEY: z
    .string()
    .min(1)
    .refine(
      (val) => decodeBase64UrlLength(val) === 65,
      "VAPID_PUBLIC_KEY must be a URL-safe base64 65-byte P-256 public key",
    ),
  VAPID_PRIVATE_KEY: z
    .string()
    .min(1)
    .refine(
      (val) => decodeBase64UrlLength(val) === 32,
      "VAPID_PRIVATE_KEY must be a URL-safe base64 32-byte private key",
    ),
  VAPID_SUBJECT: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (val) =>
        NO_CRLF_REGEX.test(val) &&
        (val.startsWith("mailto:") || val.startsWith("https://")),
      "VAPID_SUBJECT must start with mailto: or https://",
    ),
});

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/**
 * Lazily validates Web Push VAPID environment variables (F3a-08 AC-4).
 * Returns `null` when any variable is absent or invalid — push is optional and
 * must never fail boot or requests when unconfigured.
 */
export function parseVapidEnv(
  source?: Record<string, string | undefined>,
): VapidConfig | null {
  try {
    const parsed = parseRequiredEnv(vapidEnvSchema, source);
    return {
      publicKey: parsed.VAPID_PUBLIC_KEY,
      privateKey: parsed.VAPID_PRIVATE_KEY,
      subject: parsed.VAPID_SUBJECT,
    };
  } catch {
    return null;
  }
}
