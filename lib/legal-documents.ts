export type LegalDocumentKey = "terms" | "privacy" | "returns";

export type LegalDocumentStatus = "draft" | "approved";

export interface LegalDocumentMeta {
  readonly key: LegalDocumentKey;
  readonly version: string;
  readonly status: LegalDocumentStatus;
  /**
   * True while the document still contains `[[PREENCHER]]` or `[[CONFIRMAR COM JURÍDICO]]` markers.
   * When true (or when `status !== "approved"`), the page is rendered with `noindex` and excluded
   * from the sitemap, and `store.enabled` cannot be turned on.
   */
  readonly hasPlaceholders: boolean;
  readonly route: string;
  readonly settingKey:
    | "legal.termsVersion"
    | "legal.privacyVersion"
    | "legal.returnsVersion";
  readonly label: string;
}

/**
 * Single source of truth for the published legal document versions and approval status (F2-08).
 *
 * Updating a legal text requires a PR that bumps `version` (and sets `status: "approved"` plus
 * `hasPlaceholders: false` once legally approved), followed by updating the matching `legal.*Version`
 * setting in `/admin/configuracoes`.
 */
export const LEGAL_DOCUMENTS: Record<LegalDocumentKey, LegalDocumentMeta> = {
  terms: {
    key: "terms",
    version: "1.0-draft",
    status: "draft",
    hasPlaceholders: true,
    route: "/termos",
    settingKey: "legal.termsVersion",
    label: "Termos de Uso",
  },
  privacy: {
    key: "privacy",
    version: "1.0-draft",
    status: "draft",
    hasPlaceholders: true,
    route: "/privacidade",
    settingKey: "legal.privacyVersion",
    label: "Política de Privacidade",
  },
  returns: {
    key: "returns",
    version: "1.0-draft",
    status: "draft",
    hasPlaceholders: true,
    route: "/trocas-e-devolucoes",
    settingKey: "legal.returnsVersion",
    label: "Política de Trocas e Devoluções",
  },
};

export const LEGAL_DOCUMENT_KEYS: readonly LegalDocumentKey[] = [
  "terms",
  "privacy",
  "returns",
];

/**
 * Returns true only when the legal document is approved and free of unfinished placeholders.
 * Used for sitemap inclusion, `robots` indexing, and store readiness checks (F2-08 AC-4, AC-11).
 */
export function isLegalDocumentIndexable(
  doc: Pick<LegalDocumentMeta, "status" | "hasPlaceholders">,
): boolean {
  return doc.status === "approved" && !doc.hasPlaceholders;
}
