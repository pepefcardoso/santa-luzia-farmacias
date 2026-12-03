export interface MedicineSignal {
  code: string;
  matched: string;
}

interface SignalRule {
  code: string;
  pattern: RegExp;
}

/**
 * Strips diacritics (NFD) and lowercases text for deterministic word-boundary matching.
 */
export function normalizeTextForScan(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

const SIGNAL_RULES: readonly SignalRule[] = [
  // Pharmaceutical dosage units (mg, mcg, ui) — never ml or g (cosmetics)
  {
    code: "dosage_unit",
    pattern: /(?<![a-z0-9])\d+(?:[.,]\d+)?\s*(?:mg|mcg|ui)(?![a-z0-9])/g,
  },
  {
    code: "dosage_unit",
    pattern: /(?<![a-z0-9])(?:mg|mcg|ui)\/(?:ml|g|dose|comprimido|capsula)(?![a-z0-9])/g,
  },
  // Pharmaceutical dosage forms
  {
    code: "pharma_form",
    pattern:
      /(?<![a-z0-9])(?:comprimidos?|capsulas?|xaropes?|gotas|ampolas?|injetave(?:l|is)|supositorios?|colirios?|drageas?|pastilhas?\s+medicinais?)(?![a-z0-9])/g,
  },
  // Drug classes
  {
    code: "drug_class",
    pattern:
      /(?<![a-z0-9])(?:antibioticos?|anti-?inflamatorios?|analgesicos?|antipireticos?|antitermicos?|anti-?histaminicos?|corticoides?|antidepressivos?|ansioliticos?|anti-?hipertensivos?|anticoagulantes?)(?![a-z0-9])/g,
  },
  // Regulatory / prescription markers
  {
    code: "regulatory_marker",
    pattern:
      /(?<![a-z0-9])(?:tarja(?:\s+(?:vermelha|preta|amarela))?|controlados?|receita(?:\s+(?:medica|especial|azul|amarela|branca))?|retencao\s+de\s+receita|venda\s+sob\s+prescricao|registro\s+ms|principio\s+ativo|medicamentos?|posologia|bula)(?![a-z0-9])/g,
  },
  // Therapeutic / medical claims (word boundaries prevent "curativo" or "tratamento capilar")
  {
    code: "therapeutic_claim",
    pattern:
      /(?<![a-z0-9])(?:cura|trata|previne|diagnostico)(?![a-z0-9])/g,
  },
];

/**
 * Scans product text (name, description, import fields) for medicine/therapeutic signals (ADR-006).
 * Shared between F2-02 (catalog publishing) and F2-06 (CSV/XLSX import quarantine).
 */
export function scanText(text: string): MedicineSignal[] {
  if (!text || text.trim().length === 0) {
    return [];
  }

  const normalized = normalizeTextForScan(text);
  const found: MedicineSignal[] = [];
  const seen = new Set<string>();

  for (const rule of SIGNAL_RULES) {
    rule.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.pattern.exec(normalized)) !== null) {
      const matched = match[0].trim();
      const dedupeKey = `${rule.code}:${matched}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        found.push({ code: rule.code, matched });
      }
    }
  }

  return found;
}
