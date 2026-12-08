import { cents, formatBrl } from "@/lib/money";

export interface InstallmentOption {
  /** Number of installments (1..maxInstallments). */
  readonly count: number;
  /** Value in cents of installments 1..(count - 1), or the single installment when count === 1. */
  readonly baseInstallmentCents: number;
  /** Value in cents of the final installment (absorbs remainder cents so sum === totalCents). */
  readonly lastInstallmentCents: number;
  /** Exact per-installment amounts in cents; sum is guaranteed === totalCents. */
  readonly amountsCents: readonly number[];
  /** Total order amount in cents (always interest-free). */
  readonly totalCents: number;
  /** Human-readable PT-BR label (e.g., "3× de R$ 33,33 sem juros (total R$ 100,00)"). */
  readonly label: string;
}

/**
 * Pure interest-free installment calculator (F3c-01 AC-1).
 * - All arithmetic is integer math in cents (no floats).
 * - Option `1×` (à vista) is always returned for any `totalCents > 0`.
 * - Options `n >= 2` are included only when `floor(totalCents / n) >= minInstallmentCents`.
 * - Remainder cents are absorbed by the LAST installment so `sum(amountsCents) === totalCents`.
 */
export function computeInstallments(
  totalCents: number,
  maxInstallments: number,
  minInstallmentCents: number,
): InstallmentOption[] {
  if (
    !Number.isInteger(totalCents) ||
    totalCents <= 0 ||
    !Number.isInteger(maxInstallments) ||
    maxInstallments < 1 ||
    !Number.isInteger(minInstallmentCents) ||
    minInstallmentCents < 0
  ) {
    return [];
  }

  const options: InstallmentOption[] = [];

  for (let n = 1; n <= maxInstallments; n += 1) {
    const base = Math.floor(totalCents / n);
    if (n > 1 && base < minInstallmentCents) {
      break;
    }
    const remainder = totalCents - base * n;
    const last = base + remainder;

    const amounts: number[] = [];
    for (let i = 0; i < n - 1; i += 1) {
      amounts.push(base);
    }
    amounts.push(last);

    const totalFormatted = formatBrl(cents(totalCents));
    const label =
      n === 1
        ? `1× de ${totalFormatted} (à vista)`
        : remainder === 0
          ? `${n}× de ${formatBrl(cents(base))} sem juros (total ${totalFormatted})`
          : `${n}× de ${formatBrl(cents(base))} sem juros (última ${formatBrl(cents(last))}, total ${totalFormatted})`;

    options.push({
      count: n,
      baseInstallmentCents: base,
      lastInstallmentCents: last,
      amountsCents: amounts,
      totalCents,
      label,
    });
  }

  return options;
}

/**
 * Authoritative server-side check for whether `installments` is allowed for `totalCents` (F3c-01 AC-5).
 */
export function isValidInstallmentCount(
  totalCents: number,
  installments: number,
  maxInstallments: number,
  minInstallmentCents: number,
): boolean {
  if (!Number.isInteger(installments) || installments < 1) {
    return false;
  }
  const options = computeInstallments(
    totalCents,
    maxInstallments,
    minInstallmentCents,
  );
  return options.some((opt) => opt.count === installments);
}
