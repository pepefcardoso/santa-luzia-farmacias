/**
 * Monetary value in integer Brazilian centavos (BRL).
 * Never use floating-point numbers for currency amounts.
 */
export type Cents = number & { readonly __brand: "Cents" };

export class InvalidMoneyError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMoneyError";
  }
}

export function assertSafeIntegerCents(value: number): asserts value is Cents {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    !Number.isSafeInteger(value)
  ) {
    throw new InvalidMoneyError(
      `Monetary amount must be a safe integer in cents, received: ${String(value)}`,
    );
  }
}

export function cents(value: number): Cents {
  assertSafeIntegerCents(value);
  return value;
}

export function addCents(a: Cents, b: Cents): Cents {
  assertSafeIntegerCents(a);
  assertSafeIntegerCents(b);
  return cents(a + b);
}

export function sumCents(values: readonly Cents[]): Cents {
  let total = 0;
  for (const value of values) {
    assertSafeIntegerCents(value);
    total += value;
    assertSafeIntegerCents(total);
  }
  return cents(total);
}

export function subtractCents(a: Cents, b: Cents): Cents {
  assertSafeIntegerCents(a);
  assertSafeIntegerCents(b);
  return cents(a - b);
}

/**
 * Multiplies a monetary amount in cents by a finite factor,
 * rounding half away from zero to the nearest integer cent.
 */
export function multiplyCents(amount: Cents, factor: number): Cents {
  assertSafeIntegerCents(amount);
  if (typeof factor !== "number" || !Number.isFinite(factor)) {
    throw new InvalidMoneyError(
      `Multiplier must be a finite number, received: ${String(factor)}`,
    );
  }
  const raw = amount * factor;
  if (!Number.isFinite(raw)) {
    throw new InvalidMoneyError("Multiplication overflowed finite range");
  }
  const rounded = raw >= 0 ? Math.floor(raw + 0.5) : Math.ceil(raw - 0.5);
  return cents(rounded);
}

const brlFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatBrl(amount: Cents): string {
  assertSafeIntegerCents(amount);
  return brlFormatter.format(amount / 100);
}

/**
 * Formats integer cents as a schema.org decimal string (e.g. `3590` -> `"35.90"`)
 * using pure integer arithmetic without float `toFixed` (F2-07).
 */
export function formatCentsAsSchemaDecimal(amount: Cents): string {
  assertSafeIntegerCents(amount);
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  const whole = Math.trunc(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}${whole}.${frac}`;
}
