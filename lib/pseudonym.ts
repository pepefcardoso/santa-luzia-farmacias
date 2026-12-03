import "server-only";
import { createHmac } from "node:crypto";

/**
 * Truncated HMAC-SHA256 (32 hex chars). Stable pseudonym for rate-limit keys
 * and audit logs; not reversible by dictionary attack without the secret.
 */
export function pseudonymize(
  value: string,
  secret: string,
  purpose: string,
): string {
  return createHmac("sha256", secret)
    .update(`${purpose}\0${value.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
}
