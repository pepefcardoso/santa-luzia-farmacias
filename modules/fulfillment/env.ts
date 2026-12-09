import "server-only";
import { z } from "zod";
import { parseRequiredEnv } from "@/lib/env";

export const DEFAULT_ORS_BASE_URL = "https://api.openrouteservice.org";
export const DEFAULT_VIACEP_BASE_URL = "https://viacep.com.br";
export const DEFAULT_BRASILAPI_BASE_URL = "https://brasilapi.com.br";

const orsEnvSchema = z.object({
  ORS_API_KEY: z.string().min(1),
  ORS_BASE_URL: z.url().optional(),
});

export interface OrsRuntimeEnv {
  readonly apiKey: string;
  readonly baseUrl: string;
}

/**
 * Lazily validates OpenRouteService credentials only when ORS is actually invoked.
 * Never reads `process.env` directly; delegates to `parseRequiredEnv` (`lib/env.ts`).
 */
export function parseOrsEnv(
  source?: Record<string, string | undefined>,
): OrsRuntimeEnv {
  const parsed = parseRequiredEnv(orsEnvSchema, source);
  return {
    apiKey: parsed.ORS_API_KEY,
    baseUrl: (parsed.ORS_BASE_URL ?? DEFAULT_ORS_BASE_URL).replace(/\/+$/, ""),
  };
}
