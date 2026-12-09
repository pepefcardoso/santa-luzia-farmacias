import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import {
  purgeExpiredFulfillmentCaches,
  replaceDeliveryFeeBands,
} from "@/modules/fulfillment/commands";
import { quoteDeliveryInputSchema } from "@/modules/fulfillment/dto";
import { approximateDistanceM } from "@/modules/fulfillment/geo";
import {
  OUTSIDE_CITY_MESSAGE,
  quoteDelivery,
} from "@/modules/fulfillment/queries";
import { withPublicAction } from "@/modules/identity/commands";
import type { Actor } from "@/modules/identity/queries";
import { setSetting, updateUnitProfile } from "@/modules/settings/commands";
import {
  routeDestKey,
  startMockFulfillmentServers,
  type MockFulfillmentServers,
} from "@/tests/fixtures/fulfillment/mock-servers";
import {
  SYNTHETIC_AC8_CASES,
  SYNTHETIC_UNIT_ORIGIN,
} from "@/tests/fixtures/fulfillment/synthetic-addresses";
import { makeUnit, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeAdminActor(): Extract<Actor, { realm: "staff" }> {
  return {
    realm: "staff",
    id: "staff-admin-f3d02-test",
    name: "Admin F3d-02",
    email: "admin-f3d02@example.test",
    role: "admin",
    unitIds: [],
    isAdmin: true,
  };
}

function createCapturedLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString("utf8"));
      cb();
    },
  });
  const logger = createLogger({ level: "debug", destination: stream });
  return { logger, getText: () => lines.join("\n") };
}

async function seedUnitDeliveryConfig(
  ctx: IntegrationDbContext,
  unitId: string,
  options?: {
    enabled?: boolean;
    lat?: number | null;
    lng?: number | null;
    whatsapp?: string;
    maxDistanceM?: number;
    minFeeCents?: number;
    freeAboveCents?: number | null;
    approxMarginM?: number;
  },
) {
  const admin = makeAdminActor();

  const profileRes = await updateUnitProfile(
    admin,
    {
      unitId,
      legalName: "Farmácia Modelo Ltda",
      cnpj: "11222333000181",
      addressLine: "Rua Modelo Unidade, 100",
      neighborhood: "Centro Sintético",
      city: "Tubarão",
      state: "SC",
      cep: "88701000",
      lat: options?.lat === undefined ? SYNTHETIC_UNIT_ORIGIN.lat : options.lat,
      lng: options?.lng === undefined ? SYNTHETIC_UNIT_ORIGIN.lng : options.lng,
      phone: "4836220000",
      whatsapp: options?.whatsapp === undefined ? "5548999990001" : options.whatsapp,
      email: "unidade@example.test",
      pickupEnabled: true,
      deliveryEnabled: true,
      notes: null,
    },
    { db: ctx.appDb },
  );
  expect(isOk(profileRes)).toBe(true);

  const maxDistanceM = options?.maxDistanceM ?? 8000;
  expect(
    isOk(
      await setSetting(admin, "delivery.enabled", options?.enabled ?? true, {
        unitId,
        expectedVersion: 0,
        db: ctx.appDb,
      }),
    ),
  ).toBe(true);
  expect(
    isOk(
      await setSetting(admin, "delivery.maxDistanceM", maxDistanceM, {
        unitId,
        expectedVersion: 0,
        db: ctx.appDb,
      }),
    ),
  ).toBe(true);
  expect(
    isOk(
      await setSetting(admin, "delivery.minFeeCents", options?.minFeeCents ?? 500, {
        unitId,
        expectedVersion: 0,
        db: ctx.appDb,
      }),
    ),
  ).toBe(true);
  expect(
    isOk(
      await setSetting(
        admin,
        "delivery.freeAboveCents",
        options?.freeAboveCents === undefined ? 15000 : options.freeAboveCents,
        {
          unitId,
          expectedVersion: 0,
          db: ctx.appDb,
        },
      ),
    ),
  ).toBe(true);

  if (options?.approxMarginM !== undefined) {
    expect(
      isOk(
        await setSetting(admin, "delivery.approxMarginM", options.approxMarginM, {
          expectedVersion: 0,
          db: ctx.appDb,
        }),
      ),
    ).toBe(true);
  }

  const bandsRes = await replaceDeliveryFeeBands(
    admin,
    {
      unitId,
      maxDistanceM,
      bands: [
        { maxDistanceM: 2000, feeCents: 400 },
        { maxDistanceM: 4000, feeCents: 800 },
        { maxDistanceM: 6000, feeCents: 1200 },
        { maxDistanceM: 8000, feeCents: 1600 },
      ],
    },
    { db: ctx.appDb },
  );
  expect(isOk(bandsRes)).toBe(true);
}

describe.skipIf(!hasDatabase)(
  "F3d-02: quoteDelivery, CEP/Geocode/Route providers, cache, quota, privacy, and rate limit (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;
    let servers: MockFulfillmentServers;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
      servers = await startMockFulfillmentServers();
    });

    afterAll(async () => {
      await servers.close();
      await ctx.cleanup();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
      servers.reset();
    });

    function providerOverrides(timeoutMs = 3_000) {
      return {
        viaCepBaseUrl: servers.viaCepUrl,
        brasilApiBaseUrl: servers.brasilApiUrl,
        orsEnvSource: {
          ORS_API_KEY: servers.orsApiKey,
          ORS_BASE_URL: servers.orsUrl,
        },
        timeoutMs,
      };
    }

    it("F3d-02 AC-1: refuses CEP from another city with exact message and makes ZERO geocode/route calls", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id);

      servers.registerCep({
        cep: "88010001",
        street: "Rua Sintética Capital",
        neighborhood: "Centro",
        city: "Florianópolis",
        state: "SC",
        ibge: "4205407",
      });

      const result = await quoteDelivery(
        { unitId: testUnit.id, cep: "88010-001", number: "50", subtotalCents: 5000 },
        {
          db: ctx.appDb,
          clock: createFixedClock("2026-12-08T12:00:00.000Z"),
          providers: providerOverrides(),
        },
      );

      expect(result).toEqual({
        eligible: false,
        reason: "OUTSIDE_ALLOWED_CITY",
        message: OUTSIDE_CITY_MESSAGE,
      });
      expect(servers.requests.filter((r) => r.server === "ors")).toHaveLength(0);
    });

    it("F3d-02 AC-2: caches geocode (90d) and route (30d) by normalized address hash without plaintext PII, expires and purges with fixed clock", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id);

      servers.registerCep({
        cep: "88700001",
        street: "Rua São José Sintética",
        neighborhood: "Bairro Modelo",
        city: "Tubarão",
        state: "SC",
        ibge: "4218707",
      });
      servers.registerGeocode("88700001", {
        lat: -28.475,
        lng: -49.015,
        layer: "address",
        accuracy: "point",
        confidence: 0.96,
        match_type: "exact",
      });
      servers.registerRoute(routeDestKey(-28.475, -49.015), {
        distanceM: 3200,
        durationS: 420,
      });

      const day0 = createFixedClock("2026-12-08T12:00:00.000Z");

      // 1st quote -> calls ORS geocode + directions
      const first = await quoteDelivery(
        {
          unitId: testUnit.id,
          cep: "88700-001",
          street: "Rua São José Sintética",
          number: "123",
          subtotalCents: 5000,
        },
        { db: ctx.appDb, clock: day0, providers: providerOverrides() },
      );
      expect(first.eligible).toBe(true);
      if (first.eligible) {
        expect(first.distanceM).toBe(3200);
        expect(first.feeCents).toBe(800);
        expect(first.approx).toBe(false);
      }
      expect(servers.requests.filter((r) => r.server === "ors")).toHaveLength(2);

      // Verify DB rows contain ONLY hash and numeric fields (NO plaintext street/CEP/number)
      const geoRows = await ctx.appPool.query("SELECT * FROM geocode_cache");
      const routeRows = await ctx.appPool.query("SELECT * FROM route_cache");
      expect(geoRows.rows).toHaveLength(1);
      expect(routeRows.rows).toHaveLength(1);
      const serializedDb = JSON.stringify({
        geo: geoRows.rows,
        route: routeRows.rows,
      });
      expect(serializedDb).not.toContain("88700001");
      expect(serializedDb).not.toContain("Sintética");
      expect(serializedDb).not.toContain("São José");

      // 2nd quote with case/accent/whitespace variation -> 0 ORS calls!
      servers.clearRequests();
      const second = await quoteDelivery(
        {
          unitId: testUnit.id,
          cep: "88700001",
          street: "  RUA   SAO   JOSE   SINTETICA ",
          number: " 123 ",
          subtotalCents: 5000,
        },
        { db: ctx.appDb, clock: day0, providers: providerOverrides() },
      );
      expect(second.eligible).toBe(true);
      expect(servers.requests.filter((r) => r.server === "ors")).toHaveLength(0);

      // Day 31: route_cache expired (30d), geocode_cache still valid (90d) -> only directions called
      servers.clearRequests();
      const day31 = createFixedClock("2027-01-08T12:00:01.000Z");
      const third = await quoteDelivery(
        {
          unitId: testUnit.id,
          cep: "88700001",
          street: "Rua São José Sintética",
          number: "123",
          subtotalCents: 5000,
        },
        { db: ctx.appDb, clock: day31, providers: providerOverrides() },
      );
      expect(third.eligible).toBe(true);
      const orsCallsDay31 = servers.requests.filter((r) => r.server === "ors");
      expect(orsCallsDay31).toHaveLength(1);
      expect(orsCallsDay31[0]!.url).toContain("/v2/directions/driving-car");

      // Day 91: geocode_cache expired too -> cleanup purges both expired rows
      const day91 = createFixedClock("2027-03-09T12:00:01.000Z");
      const purged = await purgeExpiredFulfillmentCaches({
        db: ctx.appDb,
        clock: day91,
      });
      expect(purged.deletedGeocodeCount).toBe(1);
      expect(purged.deletedRouteCount).toBe(1);

      servers.clearRequests();
      const fourth = await quoteDelivery(
        {
          unitId: testUnit.id,
          cep: "88700001",
          street: "Rua São José Sintética",
          number: "123",
          subtotalCents: 5000,
        },
        { db: ctx.appDb, clock: day91, providers: providerOverrides() },
      );
      expect(fourth.eligible).toBe(true);
      expect(servers.requests.filter((r) => r.server === "ors")).toHaveLength(2);
    });

    it("F3d-02 AC-3: timeout, 5xx, and invalid JSON on route provider return approx=true with haversine*1.4 + margin and no error", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id, { approxMarginM: 500 });

      const dest = { lat: -28.48, lng: -49.01 };
      const expectedApproxDist = approximateDistanceM(
        SYNTHETIC_UNIT_ORIGIN,
        dest,
        500,
      );

      servers.registerCep({
        cep: "88700002",
        street: "Rua Sintética Rota Falha",
        neighborhood: "Bairro Modelo",
        city: "Tubarão",
        state: "SC",
        ibge: "4218707",
      });
      servers.registerGeocode("88700002", {
        lat: dest.lat,
        lng: dest.lng,
        layer: "address",
        accuracy: "point",
        confidence: 0.95,
        match_type: "exact",
      });

      const clock = createFixedClock("2026-12-08T12:00:00.000Z");

      // 1. Timeout
      servers.setFault("orsDirections", { type: "delay", delayMs: 400 });
      const onTimeout = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700002", number: "10", subtotalCents: 5000 },
        { db: ctx.appDb, clock, providers: providerOverrides(120) },
      );
      expect(onTimeout.eligible).toBe(true);
      if (onTimeout.eligible) {
        expect(onTimeout.approx).toBe(true);
        expect(onTimeout.distanceM).toBe(expectedApproxDist);
        expect(onTimeout.durationS).toBeNull();
      }

      // 2. 5xx
      servers.setFault("orsDirections", { type: "http", status: 502 });
      const on5xx = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700002", number: "10", subtotalCents: 5000 },
        { db: ctx.appDb, clock, providers: providerOverrides() },
      );
      expect(on5xx.eligible).toBe(true);
      if (on5xx.eligible) {
        expect(on5xx.approx).toBe(true);
        expect(on5xx.distanceM).toBe(expectedApproxDist);
      }

      // 3. Invalid JSON
      servers.setFault("orsDirections", { type: "invalid_json" });
      const onInvalidJson = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700002", number: "10", subtotalCents: 5000 },
        { db: ctx.appDb, clock, providers: providerOverrides() },
      );
      expect(onInvalidJson.eligible).toBe(true);
      if (onInvalidJson.eligible) {
        expect(onInvalidJson.approx).toBe(true);
        expect(onInvalidJson.distanceM).toBe(expectedApproxDist);
      }
    });

    it("F3d-02 AC-4: captures ALL outbound requests and verifies strict LGPD minimal payload and zero API key/PII in logs", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id);

      const captured = createCapturedLogger();
      servers.registerCep({
        cep: "88700003",
        street: "Rua Sintética Privacidade",
        neighborhood: "Bairro Modelo",
        city: "Tubarão",
        state: "SC",
        ibge: "4218707",
      });
      servers.registerGeocode("88700003", {
        lat: -28.476,
        lng: -49.016,
        layer: "address",
        accuracy: "point",
        confidence: 0.95,
        match_type: "exact",
      });

      // Even if caller passes extra unexpected properties at runtime, Zod strips them
      const result = await quoteDelivery(
        {
          unitId: testUnit.id,
          cep: "88700003",
          number: "88",
          subtotalCents: 4000,
          ...({
            customerName: "Maria Confidencial",
            phone: "48988887777",
            email: "maria@privado.test",
            orderNumber: "SL-999999",
          } as Record<string, unknown>),
        },
        {
          db: ctx.appDb,
          clock: createFixedClock("2026-12-08T12:00:00.000Z"),
          providers: { ...providerOverrides(), logger: captured.logger },
          logger: captured.logger,
        },
      );
      expect(result.eligible).toBe(true);

      expect(servers.requests.length).toBeGreaterThanOrEqual(3);
      for (const req of servers.requests) {
        const serialized = `${req.url} ${req.body}`;
        expect(serialized).not.toContain("Maria");
        expect(serialized).not.toContain("48988887777");
        expect(serialized).not.toContain("maria@privado.test");
        expect(serialized).not.toContain("SL-999999");
        expect(serialized).not.toContain(testUnit.id);
        expect(req.url).not.toContain(servers.orsApiKey);
      }

      const geocodeReq = servers.requests.find(
        (r) => r.server === "ors" && r.url.startsWith("/geocode/"),
      );
      expect(geocodeReq).toBeDefined();
      const parsed = new URL(geocodeReq!.url, "http://127.0.0.1");
      expect(Array.from(parsed.searchParams.keys()).sort()).toEqual([
        "address",
        "country",
        "locality",
        "postalcode",
        "region",
        "size",
      ]);

      const logText = captured.getText();
      expect(logText).not.toContain(servers.orsApiKey);
      expect(logText).not.toContain("88700003");
      expect(logText).not.toContain("Privacidade");
    });

    it("F3d-02 AC-5: falls back from ViaCEP to BrasilAPI; when both fail returns friendly message + unit WhatsApp", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id, { whatsapp: "5548999998888" });

      servers.registerCep({
        cep: "88700005",
        street: "Rua Sintética Fallback",
        neighborhood: "Bairro Modelo",
        city: "Tubarão",
        state: "SC",
        ibge: "4218707",
        lat: -28.474,
        lng: -49.014,
      });
      servers.registerGeocode("88700005", {
        lat: -28.474,
        lng: -49.014,
        layer: "address",
        accuracy: "point",
        confidence: 0.95,
        match_type: "exact",
      });

      const clock = createFixedClock("2026-12-08T12:00:00.000Z");

      // ViaCEP down -> BrasilAPI succeeds
      servers.setFault("viacep", { type: "http", status: 503 });
      const viaFallback = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700005", number: "15", subtotalCents: 5000 },
        { db: ctx.appDb, clock, providers: providerOverrides() },
      );
      expect(viaFallback.eligible).toBe(true);
      expect(
        servers.requests.some((r) => r.server === "brasilapi"),
      ).toBe(true);

      // Both ViaCEP and BrasilAPI down -> friendly message + unit WhatsApp
      servers.setFault("viacep", { type: "http", status: 500 });
      servers.setFault("brasilapi", { type: "http", status: 503 });
      const bothDown = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700005", number: "15", subtotalCents: 5000 },
        { db: ctx.appDb, clock, providers: providerOverrides() },
      );
      expect(bothDown.eligible).toBe(false);
      if (!bothDown.eligible) {
        expect(bothDown.reason).toBe("CEP_PROVIDER_UNAVAILABLE");
        expect(bothDown.whatsapp).toBe("5548999998888");
        expect(bothDown.message).toContain("WhatsApp");
      }
    });

    it("F3d-02 AC-6: rejects malformed third-party payloads via Zod without crashing checkout", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id);

      servers.registerCep({
        cep: "88700006",
        street: "Rua Sintética Zod",
        neighborhood: "Bairro Modelo",
        city: "Tubarão",
        state: "SC",
        ibge: "4218707",
        lat: -28.475,
        lng: -49.015,
      });

      // Malformed ORS geocode payload -> falls back cleanly to BrasilAPI CEP center with approx=true
      servers.setFault("orsGeocode", {
        type: "custom_body",
        body: { unexpected: true },
      });

      const res = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700006", number: "30", subtotalCents: 5000 },
        {
          db: ctx.appDb,
          clock: createFixedClock("2026-12-08T12:00:00.000Z"),
          providers: providerOverrides(),
        },
      );
      expect(res.eligible).toBe(true);
      if (res.eligible) {
        expect(res.approx).toBe(true);
      }
    });

    it("F3d-02 AC-7: daily quota exhaustion opens circuit -> uses approximation; next UTC day reopens circuit", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id);

      const destA = { lat: -28.474, lng: -49.014 };
      const destB = { lat: -28.478, lng: -49.018 };

      servers.registerCep({
        cep: "88700007",
        street: "Rua Sintética Cota A",
        neighborhood: "Bairro Modelo",
        city: "Tubarão",
        state: "SC",
        ibge: "4218707",
        lat: destA.lat,
        lng: destA.lng,
      });
      servers.registerGeocode("88700007", {
        lat: destA.lat,
        lng: destA.lng,
        layer: "address",
        accuracy: "point",
        confidence: 0.95,
        match_type: "exact",
      });
      servers.registerRoute(routeDestKey(destA.lat, destA.lng), {
        distanceM: 1800,
        durationS: 240,
      });

      servers.registerCep({
        cep: "88700008",
        street: "Rua Sintética Cota B",
        neighborhood: "Bairro Modelo",
        city: "Tubarão",
        state: "SC",
        ibge: "4218707",
        lat: destB.lat,
        lng: destB.lng,
      });
      servers.registerGeocode("88700008", {
        lat: destB.lat,
        lng: destB.lng,
        layer: "address",
        accuracy: "point",
        confidence: 0.95,
        match_type: "exact",
      });
      servers.registerRoute(routeDestKey(destB.lat, destB.lng), {
        distanceM: 3100,
        durationS: 380,
      });

      const day1 = createFixedClock("2026-12-08T23:50:00.000Z");
      const lowQuota = { geocodeThreshold: 2, directionsThreshold: 1 };

      // 1st quote consumes 1 directions unit (at threshold 1 -> allowed)
      const q1 = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700007", number: "1", subtotalCents: 5000 },
        {
          db: ctx.appDb,
          clock: day1,
          providers: providerOverrides(),
          quotaConfig: lowQuota,
        },
      );
      expect(q1.eligible).toBe(true);
      if (q1.eligible) {
        expect(q1.approx).toBe(false);
        expect(q1.distanceM).toBe(1800);
      }

      // 2nd quote on same day exceeds directions threshold -> circuit opens -> approx=true, zero directions calls
      servers.clearRequests();
      const q2 = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700008", number: "2", subtotalCents: 5000 },
        {
          db: ctx.appDb,
          clock: day1,
          providers: providerOverrides(),
          quotaConfig: lowQuota,
        },
      );
      expect(q2.eligible).toBe(true);
      if (q2.eligible) {
        expect(q2.approx).toBe(true);
        expect(q2.distanceM).toBe(
          approximateDistanceM(SYNTHETIC_UNIT_ORIGIN, destB, 500),
        );
      }
      expect(
        servers.requests.filter(
          (r) =>
            r.server === "ors" && r.url.includes("/v2/directions/driving-car"),
        ),
      ).toHaveLength(0);

      // Next UTC day -> circuit reopens and calls ORS directions again!
      servers.clearRequests();
      const day2 = createFixedClock("2026-12-09T00:05:00.000Z");
      const q3 = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700008", number: "2", subtotalCents: 5000 },
        {
          db: ctx.appDb,
          clock: day2,
          providers: providerOverrides(),
          quotaConfig: lowQuota,
        },
      );
      expect(q3.eligible).toBe(true);
      if (q3.eligible) {
        expect(q3.approx).toBe(false);
        expect(q3.distanceM).toBe(3100);
      }
      expect(
        servers.requests.filter(
          (r) =>
            r.server === "ors" && r.url.includes("/v2/directions/driving-car"),
        ),
      ).toHaveLength(1);
    });

    it("F3d-02 AC-8: 20 synthetic addresses produce exact expected fees and eligibility across all bands", async () => {
      const testUnit = await makeUnit(ctx);
      await seedUnitDeliveryConfig(ctx, testUnit.id, {
        maxDistanceM: 8000,
        minFeeCents: 500,
        freeAboveCents: 15000,
        approxMarginM: 500,
      });

      expect(SYNTHETIC_AC8_CASES).toHaveLength(20);

      for (const c of SYNTHETIC_AC8_CASES) {
        servers.registerCep({
          cep: c.cep,
          street: c.street,
          neighborhood: c.neighborhood,
          city: "Tubarão",
          state: "SC",
          ibge: "4218707",
          lat: c.destLat,
          lng: c.destLng,
        });
        servers.registerGeocode(c.cep, {
          lat: c.destLat,
          lng: c.destLng,
          layer: c.geocodeLayer,
          accuracy: c.geocodeAccuracy,
          confidence: c.geocodeConfidence,
          match_type: "exact",
        });
        servers.registerRoute(routeDestKey(c.destLat, c.destLng), {
          distanceM: c.routeDistanceM,
          durationS: Math.round(c.routeDistanceM / 8),
        });
      }

      const clock = createFixedClock("2026-12-08T12:00:00.000Z");

      for (const c of SYNTHETIC_AC8_CASES) {
        const res = await quoteDelivery(
          {
            unitId: testUnit.id,
            cep: c.cep,
            street: c.street,
            number: c.number,
            subtotalCents: c.subtotalCents,
          },
          { db: ctx.appDb, clock, providers: providerOverrides() },
        );

        expect(res.eligible, c.id).toBe(c.expectedEligible);
        if (res.eligible) {
          expect(res.approx, c.id).toBe(c.expectedApprox);
          expect(res.feeCents, c.id).toBe(c.expectedFeeCents);
        } else {
          expect(res.reason, c.id).toBe(c.expectedReason);
          expect(res.approx, c.id).toBe(c.expectedApprox);
        }
      }
    });

    it("handles missing unit coordinates, disabled delivery, unsupported 'google' provider, and 20/10min/IP rate limit", async () => {
      const testUnit = await makeUnit(ctx);
      const clock = createFixedClock("2026-12-08T12:00:00.000Z");

      // 1. Missing unit coordinates -> UNIT_COORDINATES_MISSING, zero external calls
      await seedUnitDeliveryConfig(ctx, testUnit.id, { lat: null, lng: null });
      const noCoords = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700001", number: "10", subtotalCents: 3000 },
        { db: ctx.appDb, clock, providers: providerOverrides() },
      );
      expect(noCoords).toMatchObject({
        eligible: false,
        reason: "UNIT_COORDINATES_MISSING",
      });
      expect(servers.requests).toHaveLength(0);

      // 2. delivery.enabled = false -> DELIVERY_DISABLED, zero external calls
      const admin = makeAdminActor();
      expect(
        isOk(
          await setSetting(admin, "delivery.enabled", false, {
            unitId: testUnit.id,
            expectedVersion: 1,
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);
      const disabled = await quoteDelivery(
        { unitId: testUnit.id, cep: "88700001", number: "10", subtotalCents: 3000 },
        { db: ctx.appDb, clock, providers: providerOverrides() },
      );
      expect(disabled).toMatchObject({
        eligible: false,
        reason: "DELIVERY_DISABLED",
      });
      expect(servers.requests).toHaveLength(0);

      // 3. delivery.distanceProvider = 'google' -> UNSUPPORTED_PROVIDER (restore global setting in finally)
      expect(
        isOk(
          await setSetting(admin, "delivery.enabled", true, {
            unitId: testUnit.id,
            expectedVersion: 2,
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);
      await updateUnitProfile(
        admin,
        {
          unitId: testUnit.id,
          legalName: "Farmácia Modelo Ltda",
          cnpj: "11222333000181",
          addressLine: "Rua Modelo Unidade, 100",
          neighborhood: "Centro Sintético",
          city: "Tubarão",
          state: "SC",
          cep: "88701000",
          lat: SYNTHETIC_UNIT_ORIGIN.lat,
          lng: SYNTHETIC_UNIT_ORIGIN.lng,
          phone: "4836220000",
          whatsapp: "5548999990001",
          email: "unidade@example.test",
          pickupEnabled: true,
          deliveryEnabled: true,
          notes: null,
        },
        { db: ctx.appDb },
      );

      expect(
        isOk(
          await setSetting(admin, "delivery.distanceProvider", "google", {
            expectedVersion: 0,
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);
      try {
        const googleRes = await quoteDelivery(
          {
            unitId: testUnit.id,
            cep: "88700001",
            number: "10",
            subtotalCents: 3000,
          },
          { db: ctx.appDb, clock, providers: providerOverrides() },
        );
        expect(googleRes).toMatchObject({
          eligible: false,
          reason: "UNSUPPORTED_PROVIDER",
        });
        expect(servers.requests).toHaveLength(0);
      } finally {
        await setSetting(admin, "delivery.distanceProvider", "ors", {
          expectedVersion: 1,
          db: ctx.appDb,
        });
      }

      // 4. Rate limit 20 requests / 10 min / IP (21st blocked)
      const action = withPublicAction(
        quoteDeliveryInputSchema,
        async ({ input }) => ({
          ok: true,
          value: await quoteDelivery(input, {
            db: ctx.appDb,
            clock,
            providers: providerOverrides(),
          }),
        }),
        {
          rateLimit: {
            key: ({ clientIp }) => `quote_delivery:${clientIp}`,
            limit: 20,
            windowSeconds: 600,
          },
          deps: {
            db: ctx.appDb,
            clock,
            clientIp: "198.51.100.42",
            headers: new Headers(),
          },
        },
      );

      for (let i = 0; i < 20; i += 1) {
        const r = await action({
          unitId: testUnit.id,
          cep: "00000-000", // invalid CEP so zero external calls
          number: "1",
        });
        expect(isOk(r)).toBe(true);
      }

      const twentyFirst = await action({
        unitId: testUnit.id,
        cep: "00000-000",
        number: "1",
      });
      expect(isErr(twentyFirst)).toBe(true);
      if (isErr(twentyFirst)) {
        expect(twentyFirst.error.code).toBe("RATE_LIMITED");
        expect(twentyFirst.error.retryAfterSeconds).toBeGreaterThan(0);
      }
    });
  },
);
