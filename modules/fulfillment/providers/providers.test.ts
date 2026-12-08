import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "@/lib/logger";
import {
  startMockFulfillmentServers,
  type MockFulfillmentServers,
} from "@/tests/fixtures/fulfillment/mock-servers";
import { BrasilApiCepProvider } from "./brasilapi";
import { classifyOrsPrecision, OpenRouteServiceProvider } from "./ors";
import { resolveDistanceProviders } from "./registry";
import {
  ProviderHttpError,
  ProviderInvalidResponseError,
  ProviderQuotaError,
  ProviderTimeoutError,
  UnsupportedDistanceProviderError,
} from "./types";
import { ViaCepProvider } from "./viacep";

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

describe("F3d-02: fulfillment providers unit tests", () => {
  let servers: MockFulfillmentServers;

  beforeAll(async () => {
    servers = await startMockFulfillmentServers();
  });

  afterAll(async () => {
    await servers.close();
  });

  beforeEach(() => {
    servers.reset();
  });

  it("classifies ORS Pelias geocoding precision objectively", () => {
    expect(
      classifyOrsPrecision({
        layer: "address",
        accuracy: "point",
        confidence: 0.95,
        match_type: "exact",
      }),
    ).toBe("address");

    expect(
      classifyOrsPrecision({
        layer: "venue",
        accuracy: "point",
        confidence: 0.8,
        match_type: "interpolated",
      }),
    ).toBe("address");

    // Low precision cases -> "cep"
    expect(
      classifyOrsPrecision({
        layer: "street",
        accuracy: "point",
        confidence: 0.95,
        match_type: "exact",
      }),
    ).toBe("cep");
    expect(
      classifyOrsPrecision({
        layer: "postalcode",
        accuracy: "centroid",
        confidence: 0.9,
        match_type: "exact",
      }),
    ).toBe("cep");
    expect(
      classifyOrsPrecision({
        layer: "address",
        accuracy: "centroid",
        confidence: 0.95,
        match_type: "exact",
      }),
    ).toBe("cep");
    expect(
      classifyOrsPrecision({
        layer: "address",
        accuracy: "point",
        confidence: 0.79,
        match_type: "exact",
      }),
    ).toBe("cep");
    expect(
      classifyOrsPrecision({
        layer: "address",
        accuracy: "point",
        confidence: 0.95,
        match_type: "fallback",
      }),
    ).toBe("cep");
    expect(classifyOrsPrecision(undefined)).toBe("cep");
  });

  it("rejects unsupported distance provider 'google' with controlled error", () => {
    expect(() => resolveDistanceProviders("google")).toThrow(
      UnsupportedDistanceProviderError,
    );
  });

  it("F3d-02 AC-6: rejects invalid/malformed responses via Zod on ViaCEP, BrasilAPI, and ORS", async () => {
    const viaCep = new ViaCepProvider({ baseUrl: servers.viaCepUrl });
    const brasilApi = new BrasilApiCepProvider({
      baseUrl: servers.brasilApiUrl,
    });
    const ors = new OpenRouteServiceProvider({
      apiKey: servers.orsApiKey,
      baseUrl: servers.orsUrl,
    });

    // ViaCEP: invalid JSON, empty body, missing required fields
    servers.setFault("viacep", { type: "invalid_json" });
    await expect(viaCep.lookupCep("88700001")).rejects.toThrow(
      ProviderInvalidResponseError,
    );
    servers.setFault("viacep", { type: "empty" });
    await expect(viaCep.lookupCep("88700001")).rejects.toThrow(
      ProviderInvalidResponseError,
    );
    servers.setFault("viacep", {
      type: "custom_body",
      body: { cep: "88700-001", uf: "SC" }, // missing localidade and ibge
    });
    await expect(viaCep.lookupCep("88700001")).rejects.toThrow(
      ProviderInvalidResponseError,
    );

    // BrasilAPI: wrong types
    servers.setFault("brasilapi", {
      type: "custom_body",
      body: { cep: 12345, state: "SANTA CATARINA", city: null },
    });
    await expect(brasilApi.lookupCep("88700001")).rejects.toThrow(
      ProviderInvalidResponseError,
    );

    // ORS geocode: wrong structure
    servers.setFault("orsGeocode", {
      type: "custom_body",
      body: { features: [{ geometry: { type: "Polygon", coordinates: [] } }] },
    });
    await expect(
      ors.geocode({
        street: "Rua Modelo",
        number: "10",
        city: "Tubarão",
        state: "SC",
        cep: "88700001",
      }),
    ).rejects.toThrow(ProviderInvalidResponseError);

    // ORS directions: empty routes array
    servers.setFault("orsDirections", {
      type: "custom_body",
      body: { routes: [] },
    });
    await expect(
      ors.route({ lat: -28.47, lng: -49.01 }, { lat: -28.48, lng: -49.02 }),
    ).rejects.toThrow(ProviderInvalidResponseError);
  });

  it("F3d-02 AC-4: sends ORS API key only in Authorization header and never logs secrets or address PII", async () => {
    const captured = createCapturedLogger();
    const ors = new OpenRouteServiceProvider({
      apiKey: servers.orsApiKey,
      baseUrl: servers.orsUrl,
      logger: captured.logger,
    });

    servers.registerGeocode("88700001", {
      lat: -28.48,
      lng: -49.02,
      layer: "address",
      accuracy: "point",
      confidence: 0.96,
      match_type: "exact",
    });

    await ors.geocode({
      street: "Rua Sintética Alfa",
      number: "42",
      city: "Tubarão",
      state: "SC",
      cep: "88700001",
    });

    // Force an error too to verify error logs never leak key/PII
    servers.setFault("orsDirections", { type: "http", status: 500 });
    await expect(
      ors.route({ lat: -28.47, lng: -49.01 }, { lat: -28.48, lng: -49.02 }),
    ).rejects.toThrow(ProviderHttpError);

    const geocodeReq = servers.requests.find(
      (r) => r.server === "ors" && r.url.startsWith("/geocode/"),
    );
    expect(geocodeReq).toBeDefined();
    expect(geocodeReq!.headers["authorization"]).toBe(servers.orsApiKey);
    expect(geocodeReq!.url).not.toContain(servers.orsApiKey);
    expect(geocodeReq!.url).not.toContain("api_key");

    const logOutput = captured.getText();
    expect(logOutput).not.toContain(servers.orsApiKey);
    expect(logOutput).not.toContain("88700001");
    expect(logOutput).not.toContain("Sintética");
  });

  it("distinguishes timeout, quota (403/429), and retriable vs non-retriable HTTP errors", async () => {
    const ors = new OpenRouteServiceProvider({
      apiKey: servers.orsApiKey,
      baseUrl: servers.orsUrl,
      timeoutMs: 120,
    });

    servers.setFault("orsDirections", { type: "delay", delayMs: 400 });
    await expect(
      ors.route({ lat: -28.47, lng: -49.01 }, { lat: -28.48, lng: -49.02 }),
    ).rejects.toThrow(ProviderTimeoutError);

    servers.setFault("orsDirections", { type: "http", status: 429 });
    await expect(
      ors.route({ lat: -28.47, lng: -49.01 }, { lat: -28.48, lng: -49.02 }),
    ).rejects.toThrow(ProviderQuotaError);

    servers.setFault("orsDirections", { type: "http", status: 403 });
    await expect(
      ors.route({ lat: -28.47, lng: -49.01 }, { lat: -28.48, lng: -49.02 }),
    ).rejects.toThrow(ProviderQuotaError);

    servers.setFault("orsDirections", { type: "http", status: 400 });
    await expect(
      ors.route({ lat: -28.47, lng: -49.01 }, { lat: -28.48, lng: -49.02 }),
    ).rejects.toMatchObject({ retriable: false, httpStatus: 400 });

    servers.setFault("orsDirections", { type: "http", status: 503 });
    await expect(
      ors.route({ lat: -28.47, lng: -49.01 }, { lat: -28.48, lng: -49.02 }),
    ).rejects.toMatchObject({ retriable: true, httpStatus: 503 });
  });
});
