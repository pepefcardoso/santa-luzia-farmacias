import "server-only";
import pino, { type DestinationStream, type Logger } from "pino";
import { getEnv } from "@/lib/env";

export const REDACT_PATHS: readonly string[] = [
  "email",
  "phone",
  "cpf",
  "password",
  "authorization",
  "cookie",
  "token",
  "address",
  "addressLine",
  "addressStreet",
  "addressZip",
  "*.email",
  "*.phone",
  "*.cpf",
  "*.password",
  "*.authorization",
  "*.cookie",
  "*.token",
  "*.address",
  "*.addressLine",
  "*.addressStreet",
  "*.addressZip",
  "*.*.email",
  "*.*.phone",
  "*.*.cpf",
  "*.*.password",
  "*.*.authorization",
  "*.*.cookie",
  "*.*.token",
  "*.*.address",
  "req.headers.authorization",
  "req.headers.cookie",
  "merchantKey",
  "merchantId",
  "MerchantKey",
  "MerchantId",
  "*.merchantKey",
  "*.merchantId",
  "*.MerchantKey",
  "*.MerchantId",
  "*.*.merchantKey",
  "*.*.merchantId",
  "req.headers.merchantkey",
  "req.headers.merchantid",
  "pan",
  "cvv",
  "cvc",
  "cardToken",
  "card_token",
  "cardNumber",
  "card_number",
  "securityCode",
  "security_code",
  "*.pan",
  "*.cvv",
  "*.cvc",
  "*.cardToken",
  "*.card_token",
  "*.cardNumber",
  "*.card_number",
  "*.securityCode",
  "*.security_code",
  "*.*.pan",
  "*.*.cvv",
  "*.*.cvc",
  "*.*.cardToken",
  "*.*.card_token",
];

const ADDRESS_KEY_PATTERN = /address/i;

function scrubAddressKeys(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubAddressKeys(item, depth + 1));
  }
  const output: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (ADDRESS_KEY_PATTERN.test(key)) {
      output[key] = "[REDACTED]";
    } else {
      output[key] = scrubAddressKeys(val, depth + 1);
    }
  }
  return output;
}

export function createLogger(options?: {
  level?: string;
  destination?: DestinationStream;
}): Logger {
  const level = options?.level ?? getEnv().LOG_LEVEL;
  return pino(
    {
      level,
      redact: {
        paths: [...REDACT_PATHS],
        censor: "[REDACTED]",
      },
      hooks: {
        logMethod(inputArgs, method) {
          const scrubbed = inputArgs.map((arg) =>
            arg && typeof arg === "object" && !(arg instanceof Error)
              ? scrubAddressKeys(arg)
              : arg,
          ) as Parameters<typeof method>;
          return method.apply(this, scrubbed);
        },
      },
      formatters: {
        level(label) {
          return { level: label };
        },
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    options?.destination,
  );
}

export const logger: Logger = createLogger();
