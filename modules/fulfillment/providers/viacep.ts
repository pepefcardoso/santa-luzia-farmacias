import "server-only";
import type { Logger } from "pino";
import { z } from "zod";
import { logger as defaultLogger } from "@/lib/logger";
import { DEFAULT_VIACEP_BASE_URL } from "../env";
import { normalizeCep } from "../geo";
import { fetchProviderJson } from "./http";
import {
  PROVIDER_DEFAULT_TIMEOUT_MS,
  ProviderInvalidResponseError,
  type CepAddress,
  type CepProvider,
} from "./types";

const viaCepNotFoundSchema = z.object({
  erro: z.union([z.literal(true), z.literal("true")]),
});

const viaCepSuccessSchema = z.object({
  cep: z.string().min(8),
  logradouro: z.string().optional().default(""),
  bairro: z.string().optional().default(""),
  localidade: z.string().min(1),
  uf: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/),
  ibge: z
    .string()
    .trim()
    .regex(/^\d{7}$/),
});

export interface ViaCepProviderOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

/**
 * ViaCEP provider (`GET /ws/{cep}/json/`).
 * Per official docs (https://viacep.com.br/):
 * - Non-existent 8-digit CEP returns HTTP 200 with `{ "erro": true }` (or `"true"`).
 * - Valid CEP returns `cep`, `logradouro`, `bairro`, `localidade`, `uf`, `ibge` (7 digits).
 * - Does not return geographic coordinates.
 */
export class ViaCepProvider implements CepProvider {
  readonly name = "viacep" as const;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn?: typeof fetch;
  private readonly log: Logger;

  constructor(options?: ViaCepProviderOptions) {
    this.baseUrl = (options?.baseUrl ?? DEFAULT_VIACEP_BASE_URL).replace(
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
      url: `${this.baseUrl}/ws/${cleanCep}/json/`,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      logger: this.log,
    });

    if (viaCepNotFoundSchema.safeParse(res.data).success) {
      return null;
    }

    const parsed = viaCepSuccessSchema.safeParse(res.data);
    if (!parsed.success) {
      this.log.warn(
        {
          provider: this.name,
          operation: "lookupCep",
          issueCount: parsed.error.issues.length,
        },
        "ViaCEP response failed Zod validation",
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
      street: data.logradouro.trim(),
      neighborhood: data.bairro.trim(),
      city: data.localidade.trim(),
      state: data.uf.toUpperCase(),
      ibgeCode: data.ibge,
      coordinates: null,
      provider: this.name,
    };
  }
}
