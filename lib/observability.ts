import "server-only";
import { randomUUID } from "node:crypto";
import { getEnv } from "@/lib/env";

export interface ObservabilityEvent {
  event_id: string;
  timestamp: string;
  level: "fatal" | "error" | "warning" | "info";
  platform: "node";
  environment?: string;
  release?: string;
  message?: string;
  exception?: {
    values: Array<{
      type: string;
      value: string;
      stacktrace?: string;
    }>;
  };
  user?: Record<string, unknown>;
  request?: {
    url?: string;
    method?: string;
    headers?: Record<string, string>;
    cookies?: unknown;
    data?: unknown;
  };
  extra?: Record<string, unknown>;
  tags?: Record<string, string>;
}

const SENSITIVE_KEY_PATTERN =
  /email|phone|telefone|celular|cpf|password|senha|authorization|cookie|token|secret|address|endereco|cep/i;

function scrubUnknown(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }
  if (typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknown(item, depth + 1));
  }
  const output: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = "[REDACTED]";
    } else {
      output[key] = scrubUnknown(val, depth + 1);
    }
  }
  return output;
}

/**
 * Sentry/GlitchTip-compatible `beforeSend` hook (F0-10 AC-1).
 * Strips all PII fields (email, phone, cpf, address, cookies, request body, auth headers).
 */
export function beforeSendScrubPii(
  event: ObservabilityEvent,
): ObservabilityEvent {
  const scrubbed: ObservabilityEvent = {
    ...event,
  };

  if (scrubbed.user) {
    const safeUser: Record<string, unknown> = {};
    if (typeof scrubbed.user.id === "string") {
      safeUser.id = scrubbed.user.id;
    }
    scrubbed.user = safeUser;
  }

  if (scrubbed.request) {
    const safeHeaders: Record<string, string> = {};
    if (scrubbed.request.headers) {
      for (const [k, v] of Object.entries(scrubbed.request.headers)) {
        safeHeaders[k] = SENSITIVE_KEY_PATTERN.test(k) ? "[REDACTED]" : v;
      }
    }
    scrubbed.request = {
      url: scrubbed.request.url ? scrubbed.request.url.split("?")[0] : undefined,
      method: scrubbed.request.method,
      headers: safeHeaders,
      // Explicitly omit cookies and request body
    };
  }

  if (scrubbed.extra) {
    scrubbed.extra = scrubUnknown(scrubbed.extra) as Record<string, unknown>;
  }

  return scrubbed;
}

export interface ParsedDsn {
  endpoint: string;
  publicKey: string;
}

export function parseSentryDsn(dsn: string): ParsedDsn | null {
  try {
    const url = new URL(dsn);
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\/+/, "");
    if (!publicKey || !projectId) {
      return null;
    }
    const endpoint = `${url.protocol}//${url.host}/api/${projectId}/store/`;
    return { endpoint, publicKey };
  } catch {
    return null;
  }
}

export async function captureServerException(
  error: unknown,
  context?: {
    request?: ObservabilityEvent["request"];
    user?: ObservabilityEvent["user"];
    extra?: Record<string, unknown>;
    tags?: Record<string, string>;
  },
): Promise<{ sent: boolean; event: ObservabilityEvent }> {
  const env = getEnv();
  const errObj = error instanceof Error ? error : new Error(String(error));

  const rawEvent: ObservabilityEvent = {
    event_id: randomUUID().replace(/-/g, ""),
    timestamp: new Date().toISOString(),
    level: "error",
    platform: "node",
    environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
    release: `${env.APP_VERSION}+${env.APP_COMMIT_SHA}`,
    exception: {
      values: [
        {
          type: errObj.name || "Error",
          value: errObj.message,
          stacktrace: errObj.stack,
        },
      ],
    },
    user: context?.user,
    request: context?.request,
    extra: context?.extra,
    tags: context?.tags,
  };

  const event = beforeSendScrubPii(rawEvent);

  if (!env.SENTRY_DSN) {
    return { sent: false, event };
  }

  const parsed = parseSentryDsn(env.SENTRY_DSN);
  if (!parsed) {
    return { sent: false, event };
  }

  try {
    const res = await fetch(parsed.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=santaluzia-node/1.0`,
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(3_000),
    });
    return { sent: res.ok, event };
  } catch {
    return { sent: false, event };
  }
}
