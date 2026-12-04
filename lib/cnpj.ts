const WEIGHTS_DV1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const WEIGHTS_DV2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;

/**
 * Strips punctuation (`.`, `/`, `-`, spaces) and uppercases a CNPJ string.
 */
export function normalizeCnpj(raw: string): string {
  return raw.replace(/[.\-/\s]+/g, "").toUpperCase();
}

function charToCnpjValue(ch: string): number {
  // Per Receita Federal IN RFB nº 2.229/2024: ASCII code - 48 ('0'->0 .. '9'->9, 'A'->17 .. 'Z'->42)
  return ch.charCodeAt(0) - 48;
}

function computeCheckDigit(
  values: readonly number[],
  weights: readonly number[],
): number {
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    sum += values[i]! * weights[i]!;
  }
  const rem = sum % 11;
  return rem < 2 ? 0 : 11 - rem;
}

/**
 * Validates both classic numeric CNPJ (`14` digits) and the new Receita Federal
 * alphanumeric CNPJ (`[0-9A-Z]{12}[0-9]{2}`) using Mod-11 check digits (F2-08 AC-8).
 */
export function isValidCnpj(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const cleaned = normalizeCnpj(raw);
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(cleaned)) {
    return false;
  }

  // Reject all-identical characters (e.g. 00000000000000, 11111111111111)
  if (/^(.)\1{13}$/.test(cleaned)) {
    return false;
  }

  const baseValues: number[] = [];
  for (let i = 0; i < 12; i++) {
    baseValues.push(charToCnpjValue(cleaned[i]!));
  }

  const dv1 = computeCheckDigit(baseValues, WEIGHTS_DV1);
  if (dv1 !== Number(cleaned[12])) {
    return false;
  }

  const dv2 = computeCheckDigit([...baseValues, dv1], WEIGHTS_DV2);
  return dv2 === Number(cleaned[13]);
}
