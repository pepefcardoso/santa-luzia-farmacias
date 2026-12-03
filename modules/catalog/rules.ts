import { scanText, type MedicineSignal } from "./medicine-signals";
import type { ProductStatus } from "./schema";

const VALID_GTIN_LENGTHS = new Set([8, 12, 13, 14]);

/**
 * Converts a PT-BR string into a URL-safe ASCII lowercase slug (F2-02 AC-8).
 */
export function slugify(input: string): string {
  const slug = input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");

  return slug || "item";
}

/**
 * Strips spaces and hyphens from a GTIN/EAN string while preserving leading zeros.
 */
export function normalizeGtin(raw: string): string {
  return raw.replace(/[\s-]+/g, "").trim();
}

/**
 * Validates GTIN-8, GTIN-12, GTIN-13, or GTIN-14 check digit (GS1 Mod-10 algorithm).
 * Always operates on strings so leading zeros are preserved (F2-02 AC-4).
 */
export function isValidGtin(raw: string): boolean {
  const digits = normalizeGtin(raw);
  if (!/^\d+$/.test(digits) || !VALID_GTIN_LENGTHS.has(digits.length)) {
    return false;
  }

  const checkDigit = Number(digits[digits.length - 1]);
  let sum = 0;
  // Walk from right to left (excluding check digit): alternating weights 3, 1, 3, 1...
  for (let i = digits.length - 2, posFromRight = 0; i >= 0; i--, posFromRight++) {
    const digit = Number(digits[i]);
    const weight = posFromRight % 2 === 0 ? 3 : 1;
    sum += digit * weight;
  }

  const expectedCheckDigit = (10 - (sum % 10)) % 10;
  return checkDigit === expectedCheckDigit;
}

export interface PromoPricingInput {
  priceCents: number;
  promoPriceCents: number | null;
  promoStartsAt: Date | null;
  promoEndsAt: Date | null;
}

export function validatePromoPricing(
  input: PromoPricingInput,
): { valid: true } | { valid: false; message: string } {
  if (!Number.isInteger(input.priceCents) || input.priceCents < 0) {
    return {
      valid: false,
      message: "O preço deve ser um número inteiro em centavos (≥ 0).",
    };
  }

  if (input.promoPriceCents !== null) {
    if (!Number.isInteger(input.promoPriceCents) || input.promoPriceCents < 0) {
      return {
        valid: false,
        message:
          "O preço promocional deve ser um número inteiro em centavos (≥ 0).",
      };
    }

    if (input.promoPriceCents >= input.priceCents) {
      return {
        valid: false,
        message: "O preço promocional deve ser menor que o preço normal.",
      };
    }
  } else if (input.promoStartsAt !== null || input.promoEndsAt !== null) {
    return {
      valid: false,
      message:
        "Informe o preço promocional ao definir datas de início ou fim da promoção.",
    };
  }

  if (
    input.promoStartsAt !== null &&
    input.promoEndsAt !== null &&
    input.promoStartsAt.getTime() >= input.promoEndsAt.getTime()
  ) {
    return {
      valid: false,
      message: "A data de início da promoção deve ser anterior à data de fim.",
    };
  }

  return { valid: true };
}

export interface PublishEvaluationInput {
  name: string;
  description: string;
  priceCents: number;
  status: ProductStatus;
  imageCount: number;
  category: {
    sellable: boolean;
    published: boolean;
    requiresReview: boolean;
  };
}

export type PublishEvaluationResult =
  | {
      eligible: true;
      requiresReview: boolean;
      signals: MedicineSignal[];
    }
  | {
      eligible: false;
      reasons: string[];
      requiresReview: boolean;
      signals: MedicineSignal[];
    };

/**
 * Evaluates all domain rules required to publish a product (F2-02, ADR-006).
 */
export function evaluatePublishRules(
  input: PublishEvaluationInput,
): PublishEvaluationResult {
  const reasons: string[] = [];
  const signals = scanText(`${input.name} ${input.description}`);
  const requiresReview = input.category.requiresReview || signals.length > 0;

  if (input.status === "archived") {
    reasons.push(
      "Produto arquivado não pode ser publicado diretamente. Desarquive-o antes de publicar.",
    );
  }

  if (input.name.trim().length < 3) {
    reasons.push("O nome do produto deve ter pelo menos 3 caracteres.");
  }

  if (input.description.trim().length < 30) {
    reasons.push("A descrição do produto deve ter pelo menos 30 caracteres.");
  }

  if (!Number.isInteger(input.priceCents) || input.priceCents <= 0) {
    reasons.push("O preço deve ser maior que zero para publicar o produto.");
  }

  if (!Number.isInteger(input.imageCount) || input.imageCount < 1) {
    reasons.push("Adicione pelo menos 1 imagem para publicar o produto.");
  }

  if (!input.category.sellable) {
    reasons.push(
      "A categoria selecionada não está marcada como vendável na loja online (ADR-006).",
    );
  }

  if (!input.category.published) {
    reasons.push("A categoria selecionada precisa estar publicada.");
  }

  if (reasons.length > 0) {
    return { eligible: false, reasons, requiresReview, signals };
  }

  return { eligible: true, requiresReview, signals };
}
