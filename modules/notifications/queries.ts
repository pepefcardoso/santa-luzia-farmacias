import "server-only";
import { parseRequiredEnv } from "@/lib/env";
import { mailEnvSchema } from "./env";

/**
 * Checks whether SMTP mail delivery is configured via environment variables
 * without attempting to connect or send any e-mail (F2-08 readiness item 6).
 */
export function isMailConfigured(
  source?: Record<string, string | undefined>,
): boolean {
  try {
    const parsed = parseRequiredEnv(mailEnvSchema, source);
    return (
      parsed.MAIL_TRANSPORT === "smtp" &&
      Boolean(parsed.SMTP_HOST && parsed.SMTP_HOST.trim().length > 0) &&
      Boolean(parsed.MAIL_FROM && parsed.MAIL_FROM.trim().length > 0)
    );
  } catch {
    return false;
  }
}
