import "server-only";
import { z } from "zod";

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.url().default("http://localhost:3000"),
});

export const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_RUNTIME: z.enum(["nodejs", "edge"]).optional(),
  NEXT_PHASE: z.string().min(1).optional(),
  APP_VERSION: z.string().min(1).default("0.2.0"),
  APP_COMMIT_SHA: z.string().min(1).default("local"),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_MIGRATOR_URL: z.string().min(1).optional(),
  SENTRY_DSN: z.url().optional(),
  SENTRY_ENVIRONMENT: z.string().min(1).optional(),
  CSP_MODE: z.enum(["report-only", "enforce"]).default("enforce"),
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
  CLIENT_IP_HEADER: z.string().min(1).optional(),
  UPLOADS_DIR: z.string().min(1).default("./uploads"),
  FIELD_ENCRYPTION_KEY: z
    .string()
    .min(1)
    .refine(
      (val) => {
        try {
          return Buffer.from(val, "base64").length === 32;
        } catch {
          return false;
        }
      },
      "FIELD_ENCRYPTION_KEY must be a base64-encoded 32-byte key",
    )
    .optional(),
  WORKER_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  FAKE_PAYMENT_ALLOW_LOCAL_E2E: z.enum(["true", "false"]).optional(),
});

export const envSchema = publicEnvSchema.extend(serverEnvSchema.shape);

export type PublicEnv = z.infer<typeof publicEnvSchema>;
export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type AppEnv = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  readonly invalidKeys: readonly string[];

  constructor(invalidKeys: readonly string[]) {
    super(
      `Invalid or missing environment variables: ${invalidKeys.join(", ")}`,
    );
    this.name = "EnvValidationError";
    this.invalidKeys = invalidKeys;
  }
}

function normalizeSource(
  source: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const cleaned: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(source)) {
    cleaned[key] = value === "" ? undefined : value;
  }
  return cleaned;
}

export function parseEnv(
  source: Record<string, string | undefined> = process.env,
  schema: z.ZodObject<z.ZodRawShape> = envSchema,
): AppEnv {
  const result = schema.safeParse(normalizeSource(source));
  if (!result.success) {
    const keys = Array.from(
      new Set(
        result.error.issues.map((issue) =>
          issue.path.length > 0 ? String(issue.path[0]) : "UNKNOWN",
        ),
      ),
    ).sort();
    throw new EnvValidationError(keys);
  }
  return result.data as AppEnv;
}

export function parseRequiredEnv<T extends z.ZodObject<z.ZodRawShape>>(
  schema: T,
  source: Record<string, string | undefined> = process.env,
): z.infer<T> {
  const result = schema.safeParse(normalizeSource(source));
  if (!result.success) {
    const keys = Array.from(
      new Set(
        result.error.issues.map((issue) =>
          issue.path.length > 0 ? String(issue.path[0]) : "UNKNOWN",
        ),
      ),
    ).sort();
    throw new EnvValidationError(keys);
  }
  return result.data;
}

const base64Key32BytesSchema = z
  .string()
  .min(1)
  .refine(
    (val) => {
      try {
        return Buffer.from(val, "base64").length === 32;
      } catch {
        return false;
      }
    },
    "Must be a base64-encoded 32-byte key",
  );

/**
 * Production boot guard schema (WS1):
 * Refuses to start the production server if any required secret, database URL,
 * HTTPS public URL, or SMTP configuration is missing or invalid.
 */
export const productionBootEnvSchema = z.object({
  NODE_ENV: z.literal("production"),
  NEXT_PUBLIC_APP_URL: z
    .url()
    .refine(
      (val) => val.startsWith("https://"),
      "NEXT_PUBLIC_APP_URL must use https:// in production",
    ),
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      (val) => val.startsWith("postgres://") || val.startsWith("postgresql://"),
      "DATABASE_URL must be a postgres:// connection string",
    ),
  AUTH_CUSTOMER_SECRET: z.string().min(32),
  AUTH_STAFF_SECRET: z.string().min(32),
  ORDER_ACCESS_COOKIE_SECRET: z.string().min(32),
  FIELD_ENCRYPTION_KEY: base64Key32BytesSchema,
  MAIL_FROM: z.string().min(3),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  CSP_MODE: z.enum(["report-only", "enforce"]).default("enforce"),
});

export type ProductionBootEnv = z.infer<typeof productionBootEnvSchema>;

/**
 * Returns true ONLY for explicit local E2E runs targeting an exact loopback host
 * (`127.0.0.1`, `localhost`, or `[::1]`) over HTTP. Never matches spoofed subdomains
 * such as `http://127.0.0.1.attacker.example`.
 */
export function isLocalE2eBootBypass(
  env: Pick<AppEnv, "FAKE_PAYMENT_ALLOW_LOCAL_E2E" | "NEXT_PUBLIC_APP_URL">,
): boolean {
  if (env.FAKE_PAYMENT_ALLOW_LOCAL_E2E !== "true") {
    return false;
  }
  try {
    const parsed = new URL(env.NEXT_PUBLIC_APP_URL);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

/**
 * Validates all required production runtime variables on server startup (WS1).
 * No-op outside `NODE_ENV=production`. Throws `EnvValidationError` listing only
 * invalid/missing keys (never values).
 */
export function validateProductionBootEnv(
  source: Record<string, string | undefined> = process.env,
): ProductionBootEnv | null {
  const normalized = normalizeSource(source);
  if (normalized.NODE_ENV !== "production") {
    return null;
  }
  return parseRequiredEnv(productionBootEnvSchema, normalized);
}

let cachedEnv: AppEnv | undefined;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = undefined;
}
