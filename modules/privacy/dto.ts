import { z } from "zod";
import type { DbExecutor } from "@/lib/db/types";

/**
 * Temporary legal document versions until F2-08 replaces them with DB settings.
 */
export const LEGAL_VERSIONS = {
  terms: "draft-0",
  privacy: "draft-0",
  marketing_email: "draft-0",
} as const;

export const CONSENT_PURPOSES = [
  "terms",
  "privacy",
  "marketing_email",
] as const;

export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export const updateMarketingConsentSchema = z.object({
  granted: z.boolean(),
});

export const submitPrivacyRequestSchema = z.object({
  type: z.enum(["export", "erasure"]),
});

export const deleteCustomerAccountSchema = z.object({
  currentPassword: z.string().min(1, "Informe sua senha atual.").max(128),
  confirmation: z
    .string()
    .trim()
    .refine(
      (v) => v === "EXCLUIR",
      'Digite "EXCLUIR" em maiúsculas para confirmar.',
    ),
});

export interface ConsentDto {
  id: string;
  purpose: ConsentPurpose;
  granted: boolean;
  documentVersion: string;
  createdAt: string;
}

export interface PrivacyRequestDto {
  id: string;
  type: "export" | "erasure";
  status: "pending_verification" | "open" | "in_progress" | "done" | "rejected";
  requestedAt: string;
  processedAt: string | null;
}

export interface PrivacyError {
  code:
    | "FORBIDDEN"
    | "INVALID_INPUT"
    | "INVALID_CREDENTIALS"
    | "RATE_LIMITED"
    | "ERASURE_BLOCKED"
    | "INTERNAL_ERROR";
  message: string;
}

/**
 * Implemented by each domain module that holds customer personal data and wired in
 * `app/_composition/privacy.ts` to keep the module dependency graph acyclic (F1-08).
 */
export interface PrivacyEraser {
  readonly domain: string;
  eraseCustomerData(
    tx: DbExecutor,
    customerId: string,
    now: Date,
  ): Promise<void>;
}

export interface PrivacyExporter {
  readonly domain: string;
  exportCustomerData(
    db: DbExecutor,
    customerId: string,
  ): Promise<Record<string, unknown>>;
}

export type CanEraseCustomerHook = (
  db: DbExecutor,
  customerId: string,
) => Promise<{ allowed: boolean; reason?: string }>;
