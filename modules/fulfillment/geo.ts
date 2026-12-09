import { createHash } from "node:crypto";

export interface GeoCoordinates {
  readonly lat: number;
  readonly lng: number;
}

export interface NormalizedAddressInput {
  readonly cep: string;
  readonly street: string;
  readonly number: string;
  readonly city: string;
  readonly state: string;
}

const EARTH_RADIUS_M = 6_371_000;
export const APPROX_ROAD_FACTOR = 1.4;

/**
 * Strips non-digits and validates Brazilian CEP (exactly 8 digits, not all zeros).
 * Returns canonical 8-digit string or `null` if invalid.
 */
export function normalizeCep(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 8 || /^0{8}$/.test(digits)) {
    return null;
  }
  return digits;
}

/**
 * Deterministic text normalization for address hashing & city comparison:
 * NFKD decompose, strip combining diacritics, lowercase, replace punctuation
 * with space, collapse whitespace, trim.
 */
export function normalizeAddressPart(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Produces the canonical normalized address string used ONLY as input to SHA-256.
 * Never persisted in plaintext.
 */
export function buildCanonicalAddressString(
  input: NormalizedAddressInput,
): string {
  const cep = normalizeCep(input.cep) ?? input.cep.replace(/\D/g, "");
  const street = normalizeAddressPart(input.street);
  const number = normalizeAddressPart(input.number);
  const city = normalizeAddressPart(input.city);
  const state = normalizeAddressPart(input.state);
  return `${cep}|${street}|${number}|${city}|${state}`;
}

/**
 * Non-reversible SHA-256 hex digest (64 chars) of the normalized address
 * scoped by provider name so provider switches do not collide.
 */
export function hashNormalizedAddress(
  input: NormalizedAddressInput,
  provider = "ors",
): string {
  const canonical = `${provider.toLowerCase()}|${buildCanonicalAddressString(input)}`;
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Non-reversible SHA-256 hex digest (64 chars) for a route between origin and destination,
 * rounding coordinates to 6 decimal places (~0.11 m precision).
 */
export function hashRouteKey(
  origin: GeoCoordinates,
  destination: GeoCoordinates,
  provider = "ors",
): string {
  const canonical = [
    provider.toLowerCase(),
    origin.lat.toFixed(6),
    origin.lng.toFixed(6),
    destination.lat.toFixed(6),
    destination.lng.toFixed(6),
  ].join("|");
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Pure Haversine great-circle distance in integer meters (rounded to nearest meter).
 */
export function haversineDistanceM(
  a: GeoCoordinates,
  b: GeoCoordinates,
): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(EARTH_RADIUS_M * c);
}

/**
 * Conservative approximated road distance in integer meters:
 * `Math.round(haversineDistanceM(a, b) * 1.4) + Math.max(0, Math.round(approxMarginM))`
 *
 * The additive margin favors conservative pricing/eligibility (avoids underpricing
 * or accepting borderline out-of-range addresses when exact road routing is unavailable).
 */
export function approximateDistanceM(
  a: GeoCoordinates,
  b: GeoCoordinates,
  approxMarginM: number,
): number {
  const straightM = haversineDistanceM(a, b);
  const margin = Number.isFinite(approxMarginM)
    ? Math.max(0, Math.round(approxMarginM))
    : 0;
  return Math.round(straightM * APPROX_ROAD_FACTOR) + margin;
}
