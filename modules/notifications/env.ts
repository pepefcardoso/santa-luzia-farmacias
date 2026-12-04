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
