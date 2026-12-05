import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface MockCieloSale {
  MerchantOrderId: string;
  Customer?: {
    Name?: string;
  };
  Payment: {
    PaymentId: string;
    Type: string;
    Provider: string;
    Amount: number;
    Currency: string;
    Country: string;
    ReceivedDate: string;
    Status: number;
    ReturnCode: string;
    ReturnMessage: string;
    SentOrderId?: string;
    AcquirerOrderId?: string;
    EndToEndId?: string;
    Tid: string;
    ProofOfSale: string;
    QrCodeString: string;
    QrCodeBase64Image: string;
    VoidedAmount?: number;
  };
}

export type MockCieloFaultMode =
  | { type: "none" }
  | { type: "http"; status: number; body?: unknown; remaining?: number }
  | { type: "delay"; delayMs: number; remaining?: number }
  | { type: "invalid_json"; remaining?: number };

export type MockCieloTarget =
  | "createSale"
  | "getSale"
  | "queryByMerchantOrderId"
  | "voidSale";

export interface MockCieloRequestRecord {
  readonly server: "api" | "query";
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface MockCieloServer {
  readonly apiUrl: string;
  readonly queryUrl: string;
  readonly merchantId: string;
  readonly merchantKey: string;
  readonly requests: MockCieloRequestRecord[];
  setFault(target: MockCieloTarget, fault: MockCieloFaultMode): void;
  markSalePaid(
    paymentId: string,
    options?: { amountCents?: number; receivedDate?: string },
  ): MockCieloSale;
  setSaleStatus(paymentId: string, status: number): MockCieloSale;
  buildNotification(
    paymentId: string,
    changeType?: number,
  ): {
    rawBody: string;
    headers: Record<string, string>;
  };
  buildInvalidNotification(): {
    rawBody: string;
    headers: Record<string, string>;
  };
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

/**
 * Local dual `node:http` test server simulating Cielo E-commerce API 3.0 (F3b-04):
 * - Transactional server (`apiUrl`): `POST /1/sales`, `PUT /1/sales/{PaymentId}/void?amount=...`
 * - Query server (`queryUrl`): `GET /1/sales/{PaymentId}`, `GET /1/sales?merchantOrderId=...`
 */
export async function startMockCieloServer(options?: {
  merchantId?: string;
  merchantKey?: string;
}): Promise<MockCieloServer> {
  const merchantId =
    options?.merchantId ?? "11111111-2222-4333-8444-555555555555";
  const merchantKey =
    options?.merchantKey ?? "SYNTHETIC_CIELO_MERCHANT_KEY_TEST_ONLY_012345";

  const salesByPaymentId = new Map<string, MockCieloSale>();
  const paymentIdsByMerchantOrderId = new Map<string, string[]>();
  const voidByRequestId = new Map<
    string,
    {
      Status: number;
      ReturnCode: string;
      ReturnMessage: string;
      AuthorizationCode: string;
      Tid: string;
      ProofOfSale: string;
    }
  >();
  const requests: MockCieloRequestRecord[] = [];
  const faults: Record<MockCieloTarget, MockCieloFaultMode> = {
    createSale: { type: "none" },
    getSale: { type: "none" },
    queryByMerchantOrderId: { type: "none" },
    voidSale: { type: "none" },
  };
  let seq = 0;

  async function applyFault(
    target: MockCieloTarget,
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
      return { handled: true, status: 200, rawBody: "<html>gateway-err</html>" };
    }

    if (fault.type === "http") {
      return {
        handled: true,
        status: fault.status,
        rawBody: JSON.stringify(
          fault.body ?? [
            {
              Code: fault.status >= 500 ? 999 : 126,
              Message: "Synthetic mock Cielo fault",
            },
          ],
        ),
      };
    }

    return { handled: false };
  }

  function checkAuth(req: IncomingMessage): boolean {
    return (
      req.headers["merchantid"] === merchantId &&
      req.headers["merchantkey"] === merchantKey
    );
  }

  const apiServer = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const urlStr = req.url ?? "/";
    const parsedUrl = new URL(urlStr, "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    const rawBody = await readBody(req);

    requests.push({
      server: "api",
      method,
      url: urlStr,
      headers: { ...req.headers },
      body: rawBody,
    });

    if (!checkAuth(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify([{ Code: 101, Message: "Unauthorized" }]));
      return;
    }

    // POST /1/sales
    if (method === "POST" && (pathname === "/1/sales" || pathname === "/1/sales/")) {
      const fault = await applyFault("createSale");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }

      let payload: {
        MerchantOrderId?: string;
        Customer?: { Name?: string };
        Payment?: {
          Type?: string;
          Provider?: string;
          Amount?: number;
          QrCode?: { Expiration?: number };
        };
      };
      try {
        payload = JSON.parse(rawBody) as typeof payload;
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify([{ Code: 100, Message: "Invalid JSON" }]));
        return;
      }

      if (
        !payload.MerchantOrderId ||
        payload.Payment?.Type !== "Pix" ||
        typeof payload.Payment.Amount !== "number" ||
        payload.Payment.Amount <= 0
      ) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([{ Code: 126, Message: "Invalid Pix sale payload" }]),
        );
        return;
      }

      seq += 1;
      const paymentId = randomUUID();
      const sale: MockCieloSale = {
        MerchantOrderId: payload.MerchantOrderId,
        Customer: payload.Customer,
        Payment: {
          PaymentId: paymentId,
          Type: "Pix",
          Provider: payload.Payment.Provider ?? "Cielo2",
          Amount: payload.Payment.Amount,
          Currency: "BRL",
          Country: "BRA",
          ReceivedDate: "2026-12-05 09:00:00",
          Status: 12, // Pending (QR Code generated)
          ReturnCode: "0",
          ReturnMessage: "Pix gerado com sucesso",
          SentOrderId: `txid-synthetic-${String(seq).padStart(4, "0")}`,
          Tid: randomUUID(),
          ProofOfSale: String(seq).padStart(8, "0"),
          QrCodeString: `00020101021226910014br.gov.bcb.pix2569pix.example.test/qr/v2/${paymentId}5204000053039865802BR5918SANTA LUZIA TESTE6007TUBARAO62070503***6304ABCD`,
          QrCodeBase64Image:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        },
      };

      salesByPaymentId.set(paymentId, sale);
      const list = paymentIdsByMerchantOrderId.get(payload.MerchantOrderId) ?? [];
      list.push(paymentId);
      paymentIdsByMerchantOrderId.set(payload.MerchantOrderId, list);

      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(sale));
      return;
    }

    // PUT /1/sales/{PaymentId}/void?amount={Amount}
    const voidMatch = pathname.match(/^\/1\/sales\/([^/]+)\/void$/);
    if (method === "PUT" && voidMatch) {
      const fault = await applyFault("voidSale");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }

      const paymentId = decodeURIComponent(voidMatch[1]!);
      const sale = salesByPaymentId.get(paymentId);
      if (!sale) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify([{ Code: 404, Message: "Sale not found" }]));
        return;
      }

      const requestIdHeader = req.headers["requestid"];
      const requestId =
        typeof requestIdHeader === "string" && requestIdHeader.length > 0
          ? requestIdHeader
          : undefined;
      if (requestId && voidByRequestId.has(requestId)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(voidByRequestId.get(requestId)));
        return;
      }

      const amountParam = Number(parsedUrl.searchParams.get("amount") ?? 0);
      const refundAmount =
        Number.isFinite(amountParam) && amountParam > 0
          ? amountParam
          : sale.Payment.Amount;

      const totalVoided = (sale.Payment.VoidedAmount ?? 0) + refundAmount;
      sale.Payment.VoidedAmount = totalVoided;
      const isFull = totalVoided >= sale.Payment.Amount;
      if (isFull) {
        sale.Payment.Status = 11; // Refunded
      }

      seq += 1;
      const voidResponse = {
        Status: isFull ? 11 : 2,
        ReturnCode: "0",
        ReturnMessage: "Operation Successful",
        AuthorizationCode: `E0000000020261205REFUND${String(seq).padStart(6, "0")}`,
        Tid: sale.Payment.Tid,
        ProofOfSale: String(seq).padStart(8, "0"),
      };

      if (requestId) {
        voidByRequestId.set(requestId, voidResponse);
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(voidResponse));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify([{ Code: 404, Message: "Not found" }]));
  });

  const queryServer = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const urlStr = req.url ?? "/";
    const parsedUrl = new URL(urlStr, "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    const rawBody = await readBody(req);

    requests.push({
      server: "query",
      method,
      url: urlStr,
      headers: { ...req.headers },
      body: rawBody,
    });

    if (!checkAuth(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify([{ Code: 101, Message: "Unauthorized" }]));
      return;
    }

    // GET /1/sales?merchantOrderId={merchantOrderId}
    if (
      method === "GET" &&
      (pathname === "/1/sales" || pathname === "/1/sales/") &&
      (parsedUrl.searchParams.has("merchantOrderId") ||
        parsedUrl.searchParams.has("MerchantOrderId"))
    ) {
      const fault = await applyFault("queryByMerchantOrderId");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }

      const merchantOrderId =
        parsedUrl.searchParams.get("merchantOrderId") ??
        parsedUrl.searchParams.get("MerchantOrderId") ??
        "";
      const ids = paymentIdsByMerchantOrderId.get(merchantOrderId) ?? [];
      if (ids.length === 0) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([{ Code: 404, Message: "MerchantOrderId not found" }]),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          Payments: ids.map((id) => ({
            PaymentId: id,
            ReceveidDate:
              salesByPaymentId.get(id)?.Payment.ReceivedDate ??
              "2026-12-05 09:00:00",
          })),
        }),
      );
      return;
    }

    // GET /1/sales/{PaymentId}
    const getMatch = pathname.match(/^\/1\/sales\/([^/]+)$/);
    if (method === "GET" && getMatch) {
      const fault = await applyFault("getSale");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }

      const paymentId = decodeURIComponent(getMatch[1]!);
      const sale = salesByPaymentId.get(paymentId);
      if (!sale) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify([{ Code: 404, Message: "Sale not found" }]));
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(sale));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify([{ Code: 404, Message: "Not found" }]));
  });

  const [apiPort, queryPort] = await Promise.all([
    listenServer(apiServer),
    listenServer(queryServer),
  ]);

  return {
    apiUrl: `http://127.0.0.1:${apiPort}`,
    queryUrl: `http://127.0.0.1:${queryPort}`,
    merchantId,
    merchantKey,
    requests,
    setFault(target, fault) {
      faults[target] = { ...fault };
    },
    markSalePaid(paymentId, opts) {
      const sale = salesByPaymentId.get(paymentId);
      if (!sale) {
        throw new Error(`Mock Cielo sale not found: ${paymentId}`);
      }
      sale.Payment.Status = 2; // PaymentConfirmed
      if (opts?.amountCents !== undefined) {
        sale.Payment.Amount = opts.amountCents;
      }
      if (opts?.receivedDate) {
        sale.Payment.ReceivedDate = opts.receivedDate;
      }
      sale.Payment.AcquirerOrderId = sale.Payment.SentOrderId;
      sale.Payment.EndToEndId = `E0000000020261205PAID${paymentId.slice(0, 8)}`;
      return sale;
    },
    setSaleStatus(paymentId, status) {
      const sale = salesByPaymentId.get(paymentId);
      if (!sale) {
        throw new Error(`Mock Cielo sale not found: ${paymentId}`);
      }
      sale.Payment.Status = status;
      return sale;
    },
    buildNotification(paymentId, changeType = 1) {
      return {
        rawBody: JSON.stringify({
          PaymentId: paymentId,
          ChangeType: changeType,
        }),
        headers: {
          "content-type": "application/json",
        },
      };
    },
    buildInvalidNotification() {
      return {
        rawBody: JSON.stringify({
          PaymentId: "not-a-uuid",
          ChangeType: 99,
        }),
        headers: {
          "content-type": "application/json",
        },
      };
    },
    reset() {
      salesByPaymentId.clear();
      paymentIdsByMerchantOrderId.clear();
      voidByRequestId.clear();
      requests.length = 0;
      faults.createSale = { type: "none" };
      faults.getSale = { type: "none" };
      faults.queryByMerchantOrderId = { type: "none" };
      faults.voidSale = { type: "none" };
      seq = 0;
    },
    async close() {
      await Promise.all([closeServer(apiServer), closeServer(queryServer)]);
    },
  };
}
