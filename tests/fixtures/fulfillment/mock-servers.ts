import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type MockFaultMode =
  | { type: "none" }
  | { type: "http"; status: number; body?: unknown; remaining?: number }
  | { type: "delay"; delayMs: number; remaining?: number }
  | { type: "invalid_json"; remaining?: number }
  | { type: "empty"; remaining?: number }
  | { type: "custom_body"; status?: number; body: unknown; remaining?: number };

export type MockFulfillmentTarget =
  | "viacep"
  | "brasilapi"
  | "orsGeocode"
  | "orsDirections";

export interface MockFulfillmentRequestRecord {
  readonly server: "viacep" | "brasilapi" | "ors";
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface MockCepFixture {
  readonly cep: string;
  readonly street: string;
  readonly neighborhood: string;
  readonly city: string;
  readonly state: string;
  readonly ibge: string;
  readonly lat?: number;
  readonly lng?: number;
}

export interface MockGeocodeFixture {
  readonly lat: number;
  readonly lng: number;
  readonly layer?: string;
  readonly accuracy?: string;
  readonly confidence?: number;
  readonly match_type?: string;
}

export interface MockRouteFixture {
  readonly distanceM: number;
  readonly durationS: number;
}

export interface MockFulfillmentServers {
  readonly viaCepUrl: string;
  readonly brasilApiUrl: string;
  readonly orsUrl: string;
  readonly orsApiKey: string;
  readonly requests: MockFulfillmentRequestRecord[];
  setFault(target: MockFulfillmentTarget, fault: MockFaultMode): void;
  registerCep(fixture: MockCepFixture): void;
  registerGeocode(postalcode: string, fixture: MockGeocodeFixture): void;
  registerRoute(destKey: string, fixture: MockRouteFixture): void;
  setDefaultRoute(fixture: MockRouteFixture): void;
  clearRequests(): void;
  reset(): void;
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function listenServer(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve(addr.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

export function routeDestKey(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`;
}

/**
 * Local `node:http` mock servers for ViaCEP, BrasilAPI CEP v2, and OpenRouteService
 * (Pelias structured geocode + v2 driving-car directions) used in F3d-02 tests.
 */
export async function startMockFulfillmentServers(options?: {
  orsApiKey?: string;
}): Promise<MockFulfillmentServers> {
  const orsApiKey =
    options?.orsApiKey ?? "SYNTHETIC_ORS_API_KEY_TEST_ONLY_987654321";

  const requests: MockFulfillmentRequestRecord[] = [];
  const cepMap = new Map<string, MockCepFixture>();
  const geocodeMap = new Map<string, MockGeocodeFixture>();
  const routeMap = new Map<string, MockRouteFixture>();
  let defaultRoute: MockRouteFixture = { distanceM: 2500, durationS: 360 };

  const faults: Record<MockFulfillmentTarget, MockFaultMode> = {
    viacep: { type: "none" },
    brasilapi: { type: "none" },
    orsGeocode: { type: "none" },
    orsDirections: { type: "none" },
  };

  async function applyFault(
    target: MockFulfillmentTarget,
  ): Promise<{ handled: boolean; status?: number; rawBody?: string }> {
    const fault = faults[target];
    if (fault.type === "none") return { handled: false };

    if (fault.remaining !== undefined) {
      if (fault.remaining <= 0) {
        faults[target] = { type: "none" };
        return { handled: false };
      }
      fault.remaining -= 1;
    }

    if (fault.type === "delay") {
      await new Promise((r) => setTimeout(r, fault.delayMs));
      return { handled: false };
    }
    if (fault.type === "invalid_json") {
      return { handled: true, status: 200, rawBody: "<html>broken-json</html>" };
    }
    if (fault.type === "empty") {
      return { handled: true, status: 200, rawBody: "" };
    }
    if (fault.type === "custom_body") {
      return {
        handled: true,
        status: fault.status ?? 200,
        rawBody: JSON.stringify(fault.body),
      };
    }
    if (fault.type === "http") {
      return {
        handled: true,
        status: fault.status,
        rawBody: JSON.stringify(
          fault.body ?? { error: `Synthetic HTTP ${fault.status}` },
        ),
      };
    }
    return { handled: false };
  }

  const viaCepServer = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const urlStr = req.url ?? "/";
    const rawBody = await readBody(req);
    requests.push({
      server: "viacep",
      method,
      url: urlStr,
      headers: { ...req.headers },
      body: rawBody,
    });

    const fault = await applyFault("viacep");
    if (fault.handled) {
      res.writeHead(fault.status ?? 500, { "Content-Type": "application/json" });
      res.end(fault.rawBody ?? "");
      return;
    }

    const match = urlStr.match(/^\/ws\/(\d{8})\/json\/?$/);
    if (!match) {
      res.writeHead(400, { "Content-Type": "text/html" });
      res.end("Bad Request");
      return;
    }

    const cep8 = match[1]!;
    const fixture = cepMap.get(cep8);
    if (!fixture) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ erro: true }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        cep: `${cep8.slice(0, 5)}-${cep8.slice(5)}`,
        logradouro: fixture.street,
        complemento: "",
        bairro: fixture.neighborhood,
        localidade: fixture.city,
        uf: fixture.state,
        ibge: fixture.ibge,
      }),
    );
  });

  const brasilApiServer = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const urlStr = req.url ?? "/";
    const rawBody = await readBody(req);
    requests.push({
      server: "brasilapi",
      method,
      url: urlStr,
      headers: { ...req.headers },
      body: rawBody,
    });

    const fault = await applyFault("brasilapi");
    if (fault.handled) {
      res.writeHead(fault.status ?? 500, { "Content-Type": "application/json" });
      res.end(fault.rawBody ?? "");
      return;
    }

    const match = urlStr.match(/^\/api\/cep\/v2\/(\d{8})\/?$/);
    if (!match) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "CEP inválido" }));
      return;
    }

    const cep8 = match[1]!;
    const fixture = cepMap.get(cep8);
    if (!fixture) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "CEP não encontrado" }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        cep: cep8,
        state: fixture.state,
        city: fixture.city,
        neighborhood: fixture.neighborhood,
        street: fixture.street,
        service: "open-cep",
        location: {
          type: "Point",
          coordinates:
            fixture.lat !== undefined && fixture.lng !== undefined
              ? {
                  longitude: String(fixture.lng),
                  latitude: String(fixture.lat),
                }
              : {},
        },
      }),
    );
  });

  const orsServer = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const urlStr = req.url ?? "/";
    const parsedUrl = new URL(urlStr, "http://127.0.0.1");
    const rawBody = await readBody(req);
    requests.push({
      server: "ors",
      method,
      url: urlStr,
      headers: { ...req.headers },
      body: rawBody,
    });

    if (req.headers["authorization"] !== orsApiKey) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    // GET /geocode/search/structured
    if (method === "GET" && parsedUrl.pathname === "/geocode/search/structured") {
      const fault = await applyFault("orsGeocode");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }

      const postalcode = parsedUrl.searchParams.get("postalcode") ?? "";
      const geo = geocodeMap.get(postalcode);
      if (!geo) {
        res.writeHead(200, { "Content-Type": "application/geo+json" });
        res.end(JSON.stringify({ type: "FeatureCollection", features: [] }));
        return;
      }

      res.writeHead(200, { "Content-Type": "application/geo+json" });
      res.end(
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "Point",
                coordinates: [geo.lng, geo.lat],
              },
              properties: {
                layer: geo.layer ?? "address",
                accuracy: geo.accuracy ?? "point",
                confidence: geo.confidence ?? 0.95,
                match_type: geo.match_type ?? "exact",
              },
            },
          ],
        }),
      );
      return;
    }

    // POST /v2/directions/driving-car
    if (
      method === "POST" &&
      parsedUrl.pathname === "/v2/directions/driving-car"
    ) {
      const fault = await applyFault("orsDirections");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }

      let body: { coordinates?: [number, number][] };
      try {
        body = JSON.parse(rawBody) as typeof body;
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid JSON" }));
        return;
      }

      const dest = body.coordinates?.[1];
      const matched = dest
        ? routeMap.get(routeDestKey(dest[1], dest[0]))
        : undefined;
      const route = matched ?? defaultRoute;

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          routes: [
            {
              summary: {
                distance: route.distanceM,
                duration: route.durationS,
              },
            },
          ],
        }),
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  const [viaCepPort, brasilApiPort, orsPort] = await Promise.all([
    listenServer(viaCepServer),
    listenServer(brasilApiServer),
    listenServer(orsServer),
  ]);

  return {
    viaCepUrl: `http://127.0.0.1:${viaCepPort}`,
    brasilApiUrl: `http://127.0.0.1:${brasilApiPort}`,
    orsUrl: `http://127.0.0.1:${orsPort}`,
    orsApiKey,
    requests,
    setFault(target, fault) {
      faults[target] = { ...fault };
    },
    registerCep(fixture) {
      cepMap.set(fixture.cep.replace(/\D/g, ""), fixture);
    },
    registerGeocode(postalcode, fixture) {
      geocodeMap.set(postalcode.replace(/\D/g, ""), fixture);
    },
    registerRoute(destKey, fixture) {
      routeMap.set(destKey, fixture);
    },
    setDefaultRoute(fixture) {
      defaultRoute = fixture;
    },
    clearRequests() {
      requests.length = 0;
    },
    reset() {
      requests.length = 0;
      cepMap.clear();
      geocodeMap.clear();
      routeMap.clear();
      defaultRoute = { distanceM: 2500, durationS: 360 };
      faults.viacep = { type: "none" };
      faults.brasilapi = { type: "none" };
      faults.orsGeocode = { type: "none" };
      faults.orsDirections = { type: "none" };
    },
    async close() {
      await Promise.all([
        closeServer(viaCepServer),
        closeServer(brasilApiServer),
        closeServer(orsServer),
      ]);
    },
  };
}
