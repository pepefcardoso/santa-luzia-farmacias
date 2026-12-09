import "server-only";
import type { Logger } from "pino";
import { z } from "zod";
import { logger as defaultLogger } from "@/lib/logger";
import { DEFAULT_ORS_BASE_URL } from "../env";
import type { GeoCoordinates } from "../geo";
import { fetchProviderJson } from "./http";
import {
  PROVIDER_DEFAULT_TIMEOUT_MS,
  ProviderInvalidResponseError,
  type GeocodePrecision,
  type GeocodeProvider,
  type GeocodeQuery,
  type GeocodeResult,
  type RouteProvider,
  type RouteResult,
} from "./types";

const orsGeocodeFeatureSchema = z.object({
  type: z.literal("Feature").optional(),
  geometry: z.object({
    type: z.literal("Point"),
    coordinates: z.tuple([
      z.number().finite().min(-180).max(180), // lng
      z.number().finite().min(-90).max(90), // lat
    ]),
  }),
  properties: z
    .object({
      layer: z.string().optional(),
      accuracy: z.string().optional(),
      confidence: z.number().finite().min(0).max(1).optional(),
      match_type: z.string().optional(),
    })
    .optional(),
});

const orsGeocodeResponseSchema = z.object({
  type: z.literal("FeatureCollection").optional(),
  features: z.array(orsGeocodeFeatureSchema),
});

const orsDirectionsRouteSchema = z.object({
  summary: z.object({
    distance: z.number().finite().min(0),
    duration: z.number().finite().min(0),
  }),
});

const orsDirectionsResponseSchema = z.object({
  routes: z.array(orsDirectionsRouteSchema).min(1),
});

export interface OrsFeatureProperties {
  readonly layer?: string;
  readonly accuracy?: string;
  readonly confidence?: number;
  readonly match_type?: string;
}

export const ORS_MIN_ADDRESS_CONFIDENCE = 0.8;

/**
 * Objective precision classification based on OpenRouteService / Pelias documentation:
 * - High precision (`"address"`):
 *   `layer` is `"address"` or `"venue"`,
 *   `accuracy` is `"point"`,
 *   `match_type` is not `"fallback"`, and
 *   `confidence` (when present) is `>= 0.8`.
 * - Low precision (`"cep"`): street-only, postalcode, neighbourhood, locality,
 *   centroid accuracy, fallback match, or confidence < 0.8.
 */
export function classifyOrsPrecision(
  props: OrsFeatureProperties | undefined,
): GeocodePrecision {
  if (!props) {
    return "cep";
  }
  const highLayer = props.layer === "address" || props.layer === "venue";
  const pointAccuracy = props.accuracy === "point";
  const notFallback = props.match_type !== "fallback";
  const highConfidence =
    props.confidence === undefined ||
    props.confidence >= ORS_MIN_ADDRESS_CONFIDENCE;

  return highLayer && pointAccuracy && notFallback && highConfidence
    ? "address"
    : "cep";
}

export interface OrsProviderOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly logger?: Logger;
}

/**
 * OpenRouteService (ORS) adapter implementing `GeocodeProvider` (Pelias structured search)
 * and `RouteProvider` (`POST /v2/directions/driving-car`).
 *
 * - Authenticates via `Authorization` HTTP header (never query string, never logged).
 * - Sends ONLY street+number, city, state, CEP, country=BR on geocode; ONLY coordinates on route.
 * - Validates every response with Zod.
 */
export class OpenRouteServiceProvider
  implements GeocodeProvider, RouteProvider
{
  readonly name = "ors" as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn?: typeof fetch;
  private readonly log: Logger;

  constructor(options: OrsProviderOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_ORS_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = options.timeoutMs ?? PROVIDER_DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn;
    this.log = options.logger ?? defaultLogger;
  }

  async geocode(query: GeocodeQuery): Promise<GeocodeResult | null> {
    const params = new URLSearchParams();
    const addressLine = [query.street.trim(), query.number.trim()]
      .filter((p) => p.length > 0)
      .join(" ");
    if (addressLine.length > 0) {
      params.set("address", addressLine);
    }
    params.set("locality", query.city.trim());
    params.set("region", query.state.trim().toUpperCase());
    params.set("postalcode", query.cep.replace(/\D/g, ""));
    params.set("country", "BR");
    params.set("size", "1");

    const res = await fetchProviderJson({
      provider: this.name,
      operation: "geocode",
      url: `${this.baseUrl}/geocode/search/structured?${params.toString()}`,
      method: "GET",
      headers: {
        Authorization: this.apiKey,
        Accept: "application/json, application/geo+json",
      },
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      logger: this.log,
      treat403AsQuota: true,
    });

    const parsed = orsGeocodeResponseSchema.safeParse(res.data);
    if (!parsed.success) {
      this.log.warn(
        {
          provider: this.name,
          operation: "geocode",
          issueCount: parsed.error.issues.length,
        },
        "ORS geocode response failed Zod validation",
      );
      throw new ProviderInvalidResponseError(this.name, "geocode");
    }

    const first = parsed.data.features[0];
    if (!first) {
      return null;
    }

    const [lng, lat] = first.geometry.coordinates;
    return {
      lat,
      lng,
      precision: classifyOrsPrecision(first.properties),
      provider: this.name,
    };
  }

  async route(
    origin: GeoCoordinates,
    destination: GeoCoordinates,
  ): Promise<RouteResult> {
    const res = await fetchProviderJson({
      provider: this.name,
      operation: "directions",
      url: `${this.baseUrl}/v2/directions/driving-car`,
      method: "POST",
      headers: {
        Authorization: this.apiKey,
        Accept: "application/json",
      },
      body: {
        coordinates: [
          [origin.lng, origin.lat],
          [destination.lng, destination.lat],
        ],
      },
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      logger: this.log,
      treat403AsQuota: true,
    });

    const parsed = orsDirectionsResponseSchema.safeParse(res.data);
    if (!parsed.success) {
      this.log.warn(
        {
          provider: this.name,
          operation: "directions",
          issueCount: parsed.error.issues.length,
        },
        "ORS directions response failed Zod validation",
      );
      throw new ProviderInvalidResponseError(this.name, "directions");
    }

    const summary = parsed.data.routes[0]!.summary;
    return {
      distanceM: Math.round(summary.distance),
      durationS: Math.round(summary.duration),
      provider: this.name,
    };
  }
}
