import { cents } from "@/lib/money";
import type {
  DeliveryFeeBandInput,
  DeliveryFeePricingSettings,
  FeeForDistanceResult,
} from "./dto";

export interface BandValidationResult {
  readonly valid: boolean;
  readonly error?: string;
}

/**
 * Validates delivery fee bands as a strictly increasing list of upper bounds
 * covering `maxDistanceM` with no overlap, no decreasing entries, no gap,
 * and no band exceeding `maxDistanceM` (F3d-01 AC-1).
 */
export function validateDeliveryFeeBands(
  bands: readonly DeliveryFeeBandInput[],
  maxDistanceM: number,
): BandValidationResult {
  if (!Number.isInteger(maxDistanceM) || maxDistanceM < 0) {
    return {
      valid: false,
      error: "A distância máxima de entrega deve ser um inteiro não negativo.",
    };
  }

  if (bands.length === 0) {
    if (maxDistanceM > 0) {
      return {
        valid: false,
        error:
          "Adicione ao menos uma faixa de frete cobrindo a distância máxima configurada.",
      };
    }
    return { valid: true };
  }

  if (maxDistanceM === 0) {
    return {
      valid: false,
      error:
        "Defina uma distância máxima de entrega maior que 0 m antes de cadastrar faixas de frete.",
    };
  }

  const seenSorts = new Set<number>();
  for (let i = 0; i < bands.length; i += 1) {
    const band = bands[i]!;
    if (!Number.isInteger(band.maxDistanceM) || band.maxDistanceM <= 0) {
      return {
        valid: false,
        error: `Faixa ${i + 1}: a distância máxima deve ser um inteiro maior que zero.`,
      };
    }
    if (!Number.isInteger(band.feeCents) || band.feeCents < 0) {
      return {
        valid: false,
        error: `Faixa ${i + 1}: o valor do frete deve ser um inteiro em centavos (>= 0).`,
      };
    }
    if (band.sort !== undefined) {
      if (!Number.isInteger(band.sort) || band.sort < 0) {
        return {
          valid: false,
          error: `Faixa ${i + 1}: a ordem deve ser um inteiro não negativo.`,
        };
      }
      if (seenSorts.has(band.sort)) {
        return {
          valid: false,
          error: `Faixa ${i + 1}: ordem duplicada (${band.sort}).`,
        };
      }
      seenSorts.add(band.sort);
    }

    if (i > 0) {
      const prev = bands[i - 1]!;
      if (band.maxDistanceM === prev.maxDistanceM) {
        return {
          valid: false,
          error: `Faixa ${i + 1}: distância sobreposta (${band.maxDistanceM} m já definido na faixa anterior).`,
        };
      }
      if (band.maxDistanceM < prev.maxDistanceM) {
        return {
          valid: false,
          error: `Faixa ${i + 1}: as distâncias devem ser estritamente crescentes (${band.maxDistanceM} m é menor que ${prev.maxDistanceM} m).`,
        };
      }
    }
  }

  const last = bands[bands.length - 1]!;
  if (last.maxDistanceM < maxDistanceM) {
    return {
      valid: false,
      error: `Lacuna na cobertura: a última faixa vai até ${last.maxDistanceM} m, mas a distância máxima configurada é ${maxDistanceM} m.`,
    };
  }

  if (last.maxDistanceM > maxDistanceM) {
    return {
      valid: false,
      error: `A última faixa (${last.maxDistanceM} m) ultrapassa a distância máxima configurada (${maxDistanceM} m).`,
    };
  }

  return { valid: true };
}

/**
 * Pure delivery fee calculation (F3d-01 AC-2).
 *
 * Evaluation order:
 * 1. Invalid distance (< 0 or non-integer) -> ineligible (`INVALID_DISTANCE`)
 * 2. Out of range (`maxDistanceM <= 0` or `distanceM > maxDistanceM`) -> ineligible (`OUT_OF_RANGE`)
 * 3. First band (ascending by `maxDistanceM`) with `distanceM <= band.maxDistanceM` (inclusive);
 *    if none covers `distanceM` -> ineligible (`NO_BAND_COVERING_DISTANCE`)
 * 4. Free delivery (`freeAboveCents !== null && subtotalCents >= freeAboveCents`) -> `0` cents
 *    (free delivery takes precedence over `minFeeCents`)
 * 5. Otherwise -> `max(band.feeCents, minFeeCents)` in integer cents.
 */
export function feeForDistance(
  bands: readonly DeliveryFeeBandInput[],
  distanceM: number,
  subtotalCents: number,
  settings: DeliveryFeePricingSettings,
): FeeForDistanceResult {
  if (!Number.isInteger(distanceM) || distanceM < 0) {
    return { eligible: false, reason: "INVALID_DISTANCE" };
  }

  if (
    !Number.isInteger(settings.maxDistanceM) ||
    settings.maxDistanceM <= 0 ||
    distanceM > settings.maxDistanceM
  ) {
    return { eligible: false, reason: "OUT_OF_RANGE" };
  }

  const sortedBands = [...bands].sort((a, b) => a.maxDistanceM - b.maxDistanceM);
  const matched = sortedBands.find((band) => distanceM <= band.maxDistanceM);
  if (!matched) {
    return { eligible: false, reason: "NO_BAND_COVERING_DISTANCE" };
  }

  if (
    settings.freeAboveCents !== null &&
    subtotalCents >= settings.freeAboveCents
  ) {
    return {
      eligible: true,
      feeCents: cents(0),
      freeDelivery: true,
      matchedBandMaxDistanceM: matched.maxDistanceM,
    };
  }

  const minFee = Math.max(0, settings.minFeeCents);
  const effectiveFee = Math.max(matched.feeCents, minFee);

  return {
    eligible: true,
    feeCents: cents(effectiveFee),
    freeDelivery: false,
    matchedBandMaxDistanceM: matched.maxDistanceM,
  };
}
