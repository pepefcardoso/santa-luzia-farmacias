import "server-only";
import { asc, eq } from "drizzle-orm";
import type { Logger } from "pino";
import { getDb } from "@/lib/db/client";
import type { CommandDeps } from "@/lib/db/types";
import { EnvValidationError } from "@/lib/env";
import { logger as defaultLogger } from "@/lib/logger";
import { systemClock } from "@/lib/time";
import { getSetting, getUnitProfile } from "@/modules/settings/queries";
import {
  getCachedGeocode,
  getCachedRoute,
  setCachedGeocode,
  setCachedRoute,
} from "./cache";
import {
  quoteDeliveryInputSchema,
  type DeliveryQuoteResultDto,
  type QuoteDeliveryInput,
} from "./dto";
import {
  approximateDistanceM,
  hashNormalizedAddress,
  hashRouteKey,
  normalizeAddressPart,
  normalizeCep,
  type GeoCoordinates,
} from "./geo";
import { feeForDistance } from "./pricing";
import {
  ProviderQuotaError,
  resolveCepProviders,
  resolveDistanceProviders,
  tripProviderCircuit,
  tryConsumeProviderQuota,
  UnsupportedDistanceProviderError,
  type CepAddress,
  type FulfillmentProviderOverrides,
  type GeocodePrecision,
  type ProviderQuotaConfig,
} from "./providers/index";
import { deliveryFeeBand } from "./schema";

export const OUTSIDE_CITY_MESSAGE = "Entregamos apenas em Tubarão";

export interface QuoteDeliveryDeps extends CommandDeps {
  readonly providers?: FulfillmentProviderOverrides;
  readonly quotaConfig?: ProviderQuotaConfig;
  readonly logger?: Logger;
}

const DEFAULT_TUBARAO_IBGE = "4218707";

function isCityEligible(
  cepAddress: CepAddress,
  allowedIbgeCodes: readonly string[],
): boolean {
  if (cepAddress.ibgeCode !== null) {
    return allowedIbgeCodes.includes(cepAddress.ibgeCode);
  }
  // BrasilAPI CEP v2 does not return IBGE code; when falling back to BrasilAPI,
  // allow only Tubarão/SC when the default Tubarão IBGE code is in the allowlist.
  return (
    allowedIbgeCodes.includes(DEFAULT_TUBARAO_IBGE) &&
    normalizeAddressPart(cepAddress.city) === "tubarao" &&
    cepAddress.state.toUpperCase() === "SC"
  );
}

/**
 * Quotes delivery eligibility, distance, and fee for a unit + destination address (F3d-02).
 *
 * Step order:
 * 1. Validate input & CEP format (zero external calls on failure)
 * 2. Check unit existence, `delivery.enabled`, unit coordinates, and `delivery.distanceProvider`
 * 3. Resolve CEP (ViaCEP -> fallback BrasilAPI v2)
 * 4. Check IBGE against `delivery.allowedIbgeCodes` (refuses outside Tubarão BEFORE geocode/route — AC-1)
 * 5. Geocode via `geocode_cache` (90d) or ORS structured search (with daily quota/circuit)
 * 6. Calculate route via `route_cache` (30d) or ORS directions (or haversine*1.4 + margin on low precision / failure / open circuit)
 * 7. Compute fee via `feeForDistance` (F3d-01)
 */
export async function quoteDelivery(
  rawInput: QuoteDeliveryInput,
  deps?: QuoteDeliveryDeps,
): Promise<DeliveryQuoteResultDto> {
  const log = deps?.logger ?? defaultLogger;
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;

  const parsedInput = quoteDeliveryInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    return {
      eligible: false,
      reason: "INVALID_CEP",
      message: "Informe um CEP e número válidos para calcular o frete.",
    };
  }

  const input = parsedInput.data;
  const cep8 = normalizeCep(input.cep);
  if (!cep8) {
    return {
      eligible: false,
      reason: "INVALID_CEP",
      message: "CEP inválido. Informe os 8 dígitos do CEP.",
    };
  }

  const [unitProfile, deliveryEnabled, distanceProviderName] =
    await Promise.all([
      getUnitProfile(input.unitId, { db }),
      getSetting("delivery.enabled", {
        unitId: input.unitId,
        db,
        fresh: true,
      }),
      getSetting("delivery.distanceProvider", { db, fresh: true }),
    ]);

  if (!unitProfile || !unitProfile.active || !deliveryEnabled) {
    return {
      eligible: false,
      reason: "DELIVERY_DISABLED",
      message: "A entrega não está disponível para esta unidade no momento.",
    };
  }

  if (
    unitProfile.lat === null ||
    unitProfile.lng === null ||
    !Number.isFinite(unitProfile.lat) ||
    !Number.isFinite(unitProfile.lng)
  ) {
    return {
      eligible: false,
      reason: "UNIT_COORDINATES_MISSING",
      message: "A entrega está temporariamente indisponível para esta unidade.",
    };
  }

  if (distanceProviderName !== "ors") {
    return {
      eligible: false,
      reason: "UNSUPPORTED_PROVIDER",
      message: "Provedor de distância configurado não é suportado nesta versão.",
    };
  }

  const unitCoords: GeoCoordinates = {
    lat: unitProfile.lat,
    lng: unitProfile.lng,
  };

  // Step 3: Resolve CEP (ViaCEP -> fallback BrasilAPI v2)
  const cepProviders = resolveCepProviders({
    ...deps?.providers,
    logger: deps?.providers?.logger ?? log,
  });

  let cepAddress: CepAddress | null = null;
  let primaryFailed = false;
  let usedFallbackCep = false;

  try {
    cepAddress = await cepProviders.primary.lookupCep(cep8);
  } catch (error) {
    primaryFailed = true;
    log.warn(
      {
        provider: cepProviders.primary.name,
        errorName: error instanceof Error ? error.name : "UnknownError",
      },
      "Primary CEP provider failed; trying fallback",
    );
  }

  if (primaryFailed) {
    usedFallbackCep = true;
    try {
      cepAddress = await cepProviders.fallback.lookupCep(cep8);
    } catch (error) {
      log.warn(
        {
          provider: cepProviders.fallback.name,
          errorName: error instanceof Error ? error.name : "UnknownError",
        },
        "Fallback CEP provider also failed",
      );
      const whatsapp = unitProfile.whatsapp.trim() || null;
      return {
        eligible: false,
        reason: "CEP_PROVIDER_UNAVAILABLE",
        message: whatsapp
          ? "Não conseguimos consultar seu CEP agora. Tente novamente em instantes ou fale conosco pelo WhatsApp."
          : "Não conseguimos consultar seu CEP agora. Tente novamente em instantes.",
        whatsapp,
      };
    }
  }

  if (!cepAddress) {
    return {
      eligible: false,
      reason: "CEP_NOT_FOUND",
      message: "CEP não encontrado. Confira os dígitos informados.",
    };
  }

  // Step 4: IBGE city restriction BEFORE any geocode or route call (AC-1)
  const allowedIbgeCodes = await getSetting("delivery.allowedIbgeCodes", {
    db,
    fresh: true,
  });

  if (!isCityEligible(cepAddress, allowedIbgeCodes)) {
    return {
      eligible: false,
      reason: "OUTSIDE_ALLOWED_CITY",
      message: OUTSIDE_CITY_MESSAGE,
    };
  }

  const effectiveStreet =
    input.street && input.street.trim().length > 0
      ? input.street.trim()
      : cepAddress.street;

  // Resolve ORS providers lazily (only now that city is eligible)
  let distanceProviders: ReturnType<typeof resolveDistanceProviders> | null =
    null;
  try {
    distanceProviders = resolveDistanceProviders(distanceProviderName, {
      ...deps?.providers,
      logger: deps?.providers?.logger ?? log,
    });
  } catch (error) {
    if (error instanceof UnsupportedDistanceProviderError) {
      return {
        eligible: false,
        reason: "UNSUPPORTED_PROVIDER",
        message:
          "Provedor de distância configurado não é suportado nesta versão.",
      };
    }
    if (error instanceof EnvValidationError) {
      log.warn(
        { missingKeys: error.invalidKeys },
        "Distance provider environment variables are not configured",
      );
    } else {
      log.warn("Failed to initialize distance provider");
    }
  }

  // Step 5: Geocode (cache 90d -> ORS -> CEP center fallback)
  const addressHash = hashNormalizedAddress(
    {
      cep: cep8,
      street: effectiveStreet,
      number: input.number,
      city: cepAddress.city,
      state: cepAddress.state,
    },
    distanceProviderName,
  );

  let destCoords: GeoCoordinates | null = null;
  let precision: GeocodePrecision = "cep";

  const cachedGeo = await getCachedGeocode(addressHash, { db, clock });
  if (cachedGeo) {
    destCoords = { lat: cachedGeo.lat, lng: cachedGeo.lng };
    precision = cachedGeo.precision;
  } else if (distanceProviders) {
    const quota = await tryConsumeProviderQuota(
      distanceProviderName,
      "geocode",
      { db, clock, quotaConfig: deps?.quotaConfig },
    );

    if (quota.allowed) {
      try {
        const geoResult = await distanceProviders.geocodeProvider.geocode({
          street: effectiveStreet,
          number: input.number,
          city: cepAddress.city,
          state: cepAddress.state,
          cep: cep8,
        });
        if (geoResult) {
          destCoords = { lat: geoResult.lat, lng: geoResult.lng };
          precision = geoResult.precision;
          await setCachedGeocode(
            addressHash,
            {
              lat: geoResult.lat,
              lng: geoResult.lng,
              provider: geoResult.provider,
              precision: geoResult.precision,
            },
            { db, clock },
          );
        }
      } catch (error) {
        if (error instanceof ProviderQuotaError) {
          await tripProviderCircuit(distanceProviderName, "geocode", {
            db,
            clock,
          });
        }
        log.warn(
          {
            provider: distanceProviderName,
            operation: "geocode",
            errorName: error instanceof Error ? error.name : "UnknownError",
          },
          "Geocode failed; falling back to CEP center if available",
        );
      }
    } else {
      log.warn(
        {
          provider: distanceProviderName,
          operation: "geocode",
          count: quota.count,
          limit: quota.limit,
        },
        "Geocode daily circuit open; falling back to CEP center",
      );
    }
  }

  // Fallback to CEP center coordinates when geocode did not resolve
  if (!destCoords) {
    if (cepAddress.coordinates) {
      destCoords = cepAddress.coordinates;
      precision = "cep";
    } else if (!usedFallbackCep) {
      try {
        const fallbackCep = await cepProviders.fallback.lookupCep(cep8);
        if (fallbackCep?.coordinates) {
          destCoords = fallbackCep.coordinates;
          precision = "cep";
        }
      } catch {
        // Ignore fallback error; handled below
      }
    }
  }

  if (!destCoords) {
    return {
      eligible: false,
      reason: "SERVICE_UNAVAILABLE",
      message:
        "Não foi possível calcular o frete para este endereço no momento. Tente novamente em instantes.",
    };
  }

  // Step 6: Route distance (cache 30d -> ORS -> haversine*1.4 + approxMarginM)
  const [approxMarginM, maxDistanceM, minFeeCents, freeAboveCents, bandRows] =
    await Promise.all([
      getSetting("delivery.approxMarginM", {
        unitId: input.unitId,
        db,
        fresh: true,
      }),
      getSetting("delivery.maxDistanceM", {
        unitId: input.unitId,
        db,
        fresh: true,
      }),
      getSetting("delivery.minFeeCents", {
        unitId: input.unitId,
        db,
        fresh: true,
      }),
      getSetting("delivery.freeAboveCents", {
        unitId: input.unitId,
        db,
        fresh: true,
      }),
      db
        .select({
          maxDistanceM: deliveryFeeBand.maxDistanceM,
          feeCents: deliveryFeeBand.feeCents,
          sort: deliveryFeeBand.sort,
        })
        .from(deliveryFeeBand)
        .where(eq(deliveryFeeBand.unitId, input.unitId))
        .orderBy(asc(deliveryFeeBand.sort)),
    ]);

  let distanceM: number;
  let durationS: number | null = null;
  let approx = false;

  if (precision === "cep") {
    distanceM = approximateDistanceM(unitCoords, destCoords, approxMarginM);
    approx = true;
  } else {
    const routeHash = hashRouteKey(
      unitCoords,
      destCoords,
      distanceProviderName,
    );
    const cachedRoute = await getCachedRoute(routeHash, { db, clock });
    if (cachedRoute) {
      distanceM = cachedRoute.distanceM;
      durationS = cachedRoute.durationS;
      approx = false;
    } else if (distanceProviders) {
      const quota = await tryConsumeProviderQuota(
        distanceProviderName,
        "directions",
        { db, clock, quotaConfig: deps?.quotaConfig },
      );

      if (quota.allowed) {
        try {
          const routeRes = await distanceProviders.routeProvider.route(
            unitCoords,
            destCoords,
          );
          distanceM = routeRes.distanceM;
          durationS = routeRes.durationS;
          approx = false;
          await setCachedRoute(
            routeHash,
            {
              distanceM: routeRes.distanceM,
              durationS: routeRes.durationS,
              provider: routeRes.provider,
            },
            { db, clock },
          );
        } catch (error) {
          if (error instanceof ProviderQuotaError) {
            await tripProviderCircuit(distanceProviderName, "directions", {
              db,
              clock,
            });
          }
          log.warn(
            {
              provider: distanceProviderName,
              operation: "directions",
              errorName: error instanceof Error ? error.name : "UnknownError",
            },
            "Route calculation failed; using approximated distance",
          );
          distanceM = approximateDistanceM(
            unitCoords,
            destCoords,
            approxMarginM,
          );
          approx = true;
        }
      } else {
        log.warn(
          {
            provider: distanceProviderName,
            operation: "directions",
            count: quota.count,
            limit: quota.limit,
          },
          "Directions daily circuit open; using approximated distance",
        );
        distanceM = approximateDistanceM(unitCoords, destCoords, approxMarginM);
        approx = true;
      }
    } else {
      distanceM = approximateDistanceM(unitCoords, destCoords, approxMarginM);
      approx = true;
    }
  }

  // Step 7: Calculate fee using F3d-01 `feeForDistance`
  const pricing = feeForDistance(bandRows, distanceM, input.subtotalCents, {
    maxDistanceM,
    minFeeCents,
    freeAboveCents,
  });

  if (!pricing.eligible) {
    const message =
      pricing.reason === "OUT_OF_RANGE"
        ? "Este endereço está fora do raio de entrega desta unidade."
        : "Não há faixa de entrega configurada para esta distância.";
    return {
      eligible: false,
      reason: pricing.reason,
      message,
      distanceM,
      approx,
    };
  }

  return {
    eligible: true,
    distanceM,
    durationS,
    feeCents: pricing.feeCents,
    freeDelivery: pricing.freeDelivery,
    approx,
    resolvedAddress: {
      cep: cep8,
      street: effectiveStreet,
      neighborhood: cepAddress.neighborhood,
      city: cepAddress.city,
      state: cepAddress.state,
      ibgeCode: cepAddress.ibgeCode,
    },
  };
}
