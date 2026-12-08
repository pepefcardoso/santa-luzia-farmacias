import "server-only";
import type { Logger } from "pino";
import { z } from "zod";
import { logger as defaultLogger } from "@/lib/logger";
import { DEFAULT_BRASILAPI_BASE_URL } from "../env";
import { normalizeCep, type GeoCoordinates } from "../geo";
import { fetchProviderJson } from "./http";
import {
  PROVIDER_DEFAULT_TIMEOUT_MS,
  ProviderInvalidResponseError,
  type CepAddress,
  type CepProvider,
} from "./types";

const brasilApiCoordinatesSchema = z
  .object({
    longitude: z.union([z.string(), z.number()]).optional(),
    latitude: z.union([z.string(), z.number()]).optional(),
  })
  .optional();

const brasilApiCepV2Schema = z.object({
  cep: z.string().min(8),
  state: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/),
  city: z.string().min(1),
  neighborhood: z.string().nullable().optional(),
  street: z.string().nullable().optional(),
  service: z.string().optional(),
  ibge: z
    .string()
    .trim()
    .regex(/^\d{7}$/)
    .optional(),
  location: z
    .object({
      type: z.string().optional(),
      coordinates: brasilApiCoordinatesSchema,
    })
    .nullable()
    .optional(),
});

function parseCoordinates(
  raw: { longitude?: string | number; latitude?: string | number } | undefined,
): GeoCoordinates | null {
  if (!raw || raw.latitude === undefined || raw.longitude === undefined) {
    return null;
  }
  const lat = Number(raw.latitude);
  const lng = Number(raw.longitude);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }
  return { lat, lng };
}

export interface BrasilApiCepProviderOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

/**
 * BrasilAPI CEP v2 provider (`GET /api/cep/v2/{cep}`).
 * Per official docs (https://brasilapi.com.br/docs#tag/CEP-V2):
 * - Returns `cep`, `state`, `city`, `neighborhood`, `street`, `service`, and optional
 *   `location: { type: "Point", coordinates: { longitude, latitude } }` (which may be `{}`).
 * - Does not reliably include the 7-digit IBGE municipality code in v2.
 * - Returns HTTP 404 when the CEP is not found across providers.
 */
export class BrasilApiCepProvider implements CepProvider {
  readonly name = "brasilapi" as const;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn?: typeof fetch;
  private readonly log: Logger;

  constructor(options?: BrasilApiCepProviderOptions) {
    this.baseUrl = (options?.baseUrl ?? DEFAULT_BRASILAPI_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = options?.timeoutMs ?? PROVIDER_DEFAULT_TIMEOUT_MS;
    this.fetchFn = options?.fetchFn;
    this.log = options?.logger ?? defaultLogger;
  }

  async lookupCep(cep8: string): Promise<CepAddress | null> {
    const cleanCep = normalizeCep(cep8);
    if (!cleanCep) {
      throw new ProviderInvalidResponseError(this.name, "lookupCep");
    }

    const res = await fetchProviderJson({
      provider: this.name,
      operation: "lookupCep",
      url: `${this.baseUrl}/api/cep/v2/${cleanCep}`,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      logger: this.log,
      allow404: true,
    });

    if (res.notFound) {
      return null;
    }

    const parsed = brasilApiCepV2Schema.safeParse(res.data);
    if (!parsed.success) {
      this.log.warn(
        {
          provider: this.name,
          operation: "lookupCep",
          issueCount: parsed.error.issues.length,
        },
        "BrasilAPI response failed Zod validation",
      );
      throw new ProviderInvalidResponseError(this.name, "lookupCep");
    }

    const data = parsed.data;
    const normalizedResultCep = normalizeCep(data.cep);
    if (!normalizedResultCep) {
      throw new ProviderInvalidResponseError(this.name, "lookupCep");
    }

    return {
      cep: normalizedResultCep,
      street: (data.street ?? "").trim(),
      neighborhood: (data.neighborhood ?? "").trim(),
      city: data.city.trim(),
      state: data.state.toUpperCase(),
      ibgeCode: data.ibge ?? null,
      coordinates: parseCoordinates(data.location?.coordinates),
      provider: this.name,
    };
  }
}
