export type AvailabilityStatus = "available" | "low" | "out";

export interface ComputeAvailabilityInput {
  onHand: number;
  reserved: number;
  margin: number;
  lowThreshold: number;
}

/**
 * Pure storefront availability computation (F2-04 AC-8).
 * Never exposes numeric stock quantities to public callers.
 */
export function computeAvailability(
  input: ComputeAvailabilityInput,
): AvailabilityStatus {
  const effective = Math.max(0, input.onHand - input.reserved - input.margin);
  if (effective <= 0) {
    return "out";
  }
  if (effective <= input.lowThreshold) {
    return "low";
  }
  return "available";
}
