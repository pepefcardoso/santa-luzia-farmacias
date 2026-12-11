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
    Provider?: string;
    Amount: number;
    Installments?: number;
    Capture?: boolean;
    SoftDescriptor?: string;
    Currency: string;
    Country: string;
    ReceivedDate: string;
    CapturedDate?: string;
    Status: number;
    ReturnCode: string;
    ReturnMessage: string;
    ProviderReturnCode?: string;
    AuthorizationCode?: string;
    AuthenticationUrl?: string;
    SentOrderId?: string;
    AcquirerOrderId?: string;
    EndToEndId?: string;
    Tid: string;
    ProofOfSale: string;
    QrCodeString?: string;
    QrCodeBase64Image?: string;
    VoidedAmount?: number;
    FraudAnalysis?: {
      Id?: string;
      Status: number;
      StatusDescription?: string;
    };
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
  | "voidSale"
  | "sopAccessToken"
  | "sopTokenize";

export interface MockCieloRequestRecord {
  readonly server: "api" | "query" | "sop";
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface MockCieloServer {
  readonly apiUrl: string;
  readonly queryUrl: string;
  readonly sopUrl: string;
  readonly merchantId: string;
  readonly merchantKey: string;
  readonly sopClientId: string;
  readonly sopClientSecret: string;
  readonly requests: MockCieloRequestRecord[];
  readonly issuedSopAccessTokens: string[];
  setFault(target: MockCieloTarget, fault: MockCieloFaultMode): void;
  setSopTokenTiming(opts: {
    ttlSeconds?: number;
    rawIssued?: string | undefined;
    rawExpiresIn?: string | number | undefined;
  } | null): void;
  setVoidSettlementMode(mode: "same_day" | "settled"): void;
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
  const sopClientId = "synthetic-cielo-sop-client-id";
  const sopClientSecret = "SYNTHETIC_CIELO_SOP_CLIENT_SECRET_TEST_ONLY_999";

  const salesByPaymentId = new Map<string, MockCieloSale>();
  const paymentIdsByMerchantOrderId = new Map<string, string[]>();
  const usedPaymentTokens = new Set<string>();
  const sopTokenOutcomes = new Map<
    string,
    "approve" | "decline" | "review" | "3ds"
  >();
  let voidSettlementMode: "same_day" | "settled" = "settled";
  const voidByRequestId = new Map<
    string,
    {
      Status: number;
      ReturnCode: string;
      ReturnMessage: string;
      ReasonCode: number;
      AuthorizationCode: string;
      Tid: string;
      ProofOfSale: string;
    }
  >();
  const requests: MockCieloRequestRecord[] = [];
  const issuedSopAccessTokens: string[] = [];
  const unusedSopAccessTokens = new Set<string>();
  let sopAccessTokenSeq = 0;
  let sopTokenTimingOverride: {
    ttlSeconds?: number;
    rawIssued?: string | undefined;
    rawExpiresIn?: string | number | undefined;
  } | null = null;

  function formatCieloSopTimestamp(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
  }
  const faults: Record<MockCieloTarget, MockCieloFaultMode> = {
    createSale: { type: "none" },
    getSale: { type: "none" },
    queryByMerchantOrderId: { type: "none" },
    voidSale: { type: "none" },
    sopAccessToken: { type: "none" },
    sopTokenize: { type: "none" },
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
          Installments?: number;
          Interest?: string;
          Capture?: boolean;
          SoftDescriptor?: string;
          QrCode?: { Expiration?: number };
          CreditCard?: { PaymentToken?: string };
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
        typeof payload.Payment?.Amount !== "number" ||
        payload.Payment.Amount <= 0
      ) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([{ Code: 126, Message: "Invalid sale payload" }]),
        );
        return;
      }

      if (payload.Payment.Type === "CreditCard") {
        const paymentToken = payload.Payment.CreditCard?.PaymentToken;
        if (!paymentToken || paymentToken.trim().length < 8) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              { Code: 180, Message: "The provided Card PaymentToken was not found" },
            ]),
          );
          return;
        }

        if (usedPaymentTokens.has(paymentToken)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify([
              { Code: 180, Message: "The provided Card PaymentToken was not found" },
            ]),
          );
          return;
        }
        usedPaymentTokens.add(paymentToken);

        const mappedOutcome =
          sopTokenOutcomes.get(paymentToken) ??
          (paymentToken.includes("decline")
            ? "decline"
            : paymentToken.includes("review")
              ? "review"
              : paymentToken.includes("3ds")
                ? "3ds"
                : "approve");

        seq += 1;
        const paymentId = randomUUID();
        let sale: MockCieloSale;

        if (mappedOutcome === "decline") {
          sale = {
            MerchantOrderId: payload.MerchantOrderId,
            Customer: payload.Customer,
            Payment: {
              PaymentId: paymentId,
              Type: "CreditCard",
              Amount: payload.Payment.Amount,
              Installments: payload.Payment.Installments ?? 1,
              Capture: payload.Payment.Capture ?? true,
              SoftDescriptor: payload.Payment.SoftDescriptor,
              Currency: "BRL",
              Country: "BRA",
              ReceivedDate: "2026-12-08 09:00:00",
              Status: 3, // Denied
              ReturnCode: "05",
              ReturnMessage: "Not Authorized",
              ProviderReturnCode: "05",
              Tid: randomUUID(),
              ProofOfSale: String(seq).padStart(8, "0"),
            },
          };
        } else if (mappedOutcome === "review") {
          sale = {
            MerchantOrderId: payload.MerchantOrderId,
            Customer: payload.Customer,
            Payment: {
              PaymentId: paymentId,
              Type: "CreditCard",
              Amount: payload.Payment.Amount,
              Installments: payload.Payment.Installments ?? 1,
              Capture: payload.Payment.Capture ?? true,
              SoftDescriptor: payload.Payment.SoftDescriptor,
              Currency: "BRL",
              Country: "BRA",
              ReceivedDate: "2026-12-08 09:00:00",
              Status: 1, // Authorized, pending antifraud review
              ReturnCode: "4",
              ReturnMessage: "Operation Successful",
              Tid: randomUUID(),
              ProofOfSale: String(seq).padStart(8, "0"),
              FraudAnalysis: {
                Id: `fa-${paymentId}`,
                Status: 4, // Review
                StatusDescription: "Review",
              },
            },
          };
        } else if (mappedOutcome === "3ds") {
          sale = {
            MerchantOrderId: payload.MerchantOrderId,
            Customer: payload.Customer,
            Payment: {
              PaymentId: paymentId,
              Type: "CreditCard",
              Amount: payload.Payment.Amount,
              Installments: payload.Payment.Installments ?? 1,
              Capture: payload.Payment.Capture ?? true,
              SoftDescriptor: payload.Payment.SoftDescriptor,
              Currency: "BRL",
              Country: "BRA",
              ReceivedDate: "2026-12-08 09:00:00",
              Status: 0, // NotFinished
              ReturnCode: "475",
              ReturnMessage: "Authentication Required",
              AuthenticationUrl: `https://3ds.example.test/challenge/${paymentId}`,
              Tid: randomUUID(),
              ProofOfSale: String(seq).padStart(8, "0"),
            },
          };
        } else {
          sale = {
            MerchantOrderId: payload.MerchantOrderId,
            Customer: payload.Customer,
            Payment: {
              PaymentId: paymentId,
              Type: "CreditCard",
              Amount: payload.Payment.Amount,
              Installments: payload.Payment.Installments ?? 1,
              Capture: payload.Payment.Capture ?? true,
              SoftDescriptor: payload.Payment.SoftDescriptor,
              Currency: "BRL",
              Country: "BRA",
              ReceivedDate: "2026-12-08 09:00:00",
              CapturedDate: "2026-12-08 09:00:01",
              Status: 2, // PaymentConfirmed
              ReturnCode: "6",
              ReturnMessage: "Operation Successful",
              ProviderReturnCode: "00",
              AuthorizationCode: `AUTH${String(seq).padStart(6, "0")}`,
              Tid: randomUUID(),
              ProofOfSale: String(seq).padStart(8, "0"),
            },
          };
        }

        salesByPaymentId.set(paymentId, sale);
        const list = paymentIdsByMerchantOrderId.get(payload.MerchantOrderId) ?? [];
        list.push(paymentId);
        paymentIdsByMerchantOrderId.set(payload.MerchantOrderId, list);

        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify(sale));
        return;
      }

      if (payload.Payment.Type !== "Pix") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([{ Code: 126, Message: "Unsupported Payment.Type" }]),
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
      if (totalVoided > sale.Payment.Amount) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            { Code: 51, Message: "Void amount exceeds original sale amount" },
          ]),
        );
        return;
      }
      sale.Payment.VoidedAmount = totalVoided;
      const isFull = totalVoided >= sale.Payment.Amount;
      const fullStatus = voidSettlementMode === "same_day" ? 10 : 11;
      if (isFull) {
        sale.Payment.Status = fullStatus;
      }

      seq += 1;
      const voidResponse = {
        Status: isFull ? fullStatus : 2,
        ReturnCode: isFull ? "9" : "0",
        ReturnMessage: "Operation Successful",
        ReasonCode: 0,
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

  const sopServer = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const urlStr = req.url ?? "/";
    const parsedUrl = new URL(urlStr, "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    const rawBody = await readBody(req);

    requests.push({
      server: "sop",
      method,
      url: urlStr,
      headers: { ...req.headers },
      body: rawBody,
    });

    // POST /oauth2/token
    if (method === "POST" && pathname === "/oauth2/token") {
      const expectedBasic = `Basic ${Buffer.from(`${sopClientId}:${sopClientSecret}`, "utf8").toString("base64")}`;
      if (req.headers["authorization"] !== expectedBasic) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_client" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: "synthetic-oauth-bearer-token-123456",
          expires_in: 1200,
        }),
      );
      return;
    }

    // POST /post/api/public/v2/accesstoken
    if (method === "POST" && pathname === "/post/api/public/v2/accesstoken") {
      const fault = await applyFault("sopAccessToken");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }
      if (
        req.headers["merchantid"] !== merchantId ||
        req.headers["authorization"] !==
          "Bearer synthetic-oauth-bearer-token-123456"
      ) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Message: "Unauthorized" }));
        return;
      }
      sopAccessTokenSeq += 1;
      // 15-byte ASCII payload -> 20-char pure Base64 matching silentorderpost-1.0.min.js AccessToken regex (REV-1)
      const uniqueSopAccessToken = Buffer.from(
        `sl-sop-tok-${String(sopAccessTokenSeq).padStart(4, "0")}`,
        "utf8",
      ).toString("base64");
      issuedSopAccessTokens.push(uniqueSopAccessToken);
      unusedSopAccessTokens.add(uniqueSopAccessToken);

      const issuedDate = new Date();
      const ttlSeconds = sopTokenTimingOverride?.ttlSeconds ?? 20 * 60;
      const expiresDate = new Date(issuedDate.getTime() + ttlSeconds * 1_000);
      const issuedField =
        sopTokenTimingOverride && "rawIssued" in sopTokenTimingOverride
          ? sopTokenTimingOverride.rawIssued
          : formatCieloSopTimestamp(issuedDate);
      const expiresInField =
        sopTokenTimingOverride && "rawExpiresIn" in sopTokenTimingOverride
          ? sopTokenTimingOverride.rawExpiresIn
          : formatCieloSopTimestamp(expiresDate);

      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          MerchantId: merchantId,
          AccessToken: uniqueSopAccessToken,
          ...(issuedField !== undefined ? { Issued: issuedField } : {}),
          ...(expiresInField !== undefined ? { ExpiresIn: expiresInField } : {}),
        }),
      );
      return;
    }

    // POST /post/api/public/v1/card (browser-side SOP tokenization — form-urlencoded only)
    if (method === "POST" && pathname === "/post/api/public/v1/card") {
      const fault = await applyFault("sopTokenize");
      if (fault.handled) {
        res.writeHead(fault.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(fault.rawBody ?? "");
        return;
      }
      const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        res.writeHead(415, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Message: "Unsupported Media Type" }));
        return;
      }
      if (!contentType.includes("application/x-www-form-urlencoded")) {
        res.writeHead(415, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Message: "Unsupported Media Type" }));
        return;
      }
      const params = new URLSearchParams(rawBody);
      const accessToken = params.get("AccessToken");
      const rawNumber = params.get("RawNumber");
      const securityCode = params.get("SecurityCode");
      if (!accessToken || !unusedSopAccessTokens.has(accessToken)) {
        // Synthetic 400 response for reused/unknown AccessToken (REV-1; real Cielo payload to be verified in AC-8 sandbox)
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            Message: "Synthetic: AccessToken invalid or already consumed",
          }),
        );
        return;
      }
      // Single-use: invalidate immediately on first use (REV-1)
      unusedSopAccessTokens.delete(accessToken);

      if (!rawNumber || !securityCode) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ Message: "Invalid card tokenization request" }));
        return;
      }

      const digits = rawNumber.replace(/\D/g, "");
      const outcome: "approve" | "decline" | "review" | "3ds" =
        digits.endsWith("0002")
          ? "decline"
          : digits.endsWith("0003")
            ? "review"
            : digits.endsWith("0004")
              ? "3ds"
              : "approve";
      const paymentToken = randomUUID();
      sopTokenOutcomes.set(paymentToken, outcome);

      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          PaymentToken: paymentToken,
          Brand: "Visa",
        }),
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify([{ Code: 404, Message: "Not found" }]));
  });

  const [apiPort, queryPort, sopPort] = await Promise.all([
    listenServer(apiServer),
    listenServer(queryServer),
    listenServer(sopServer),
  ]);

  return {
    apiUrl: `http://127.0.0.1:${apiPort}`,
    queryUrl: `http://127.0.0.1:${queryPort}`,
    sopUrl: `http://127.0.0.1:${sopPort}`,
    merchantId,
    merchantKey,
    sopClientId,
    sopClientSecret,
    requests,
    issuedSopAccessTokens,
    setFault(target, fault) {
      faults[target] = { ...fault };
    },
    setSopTokenTiming(opts) {
      sopTokenTimingOverride = opts;
    },
    setVoidSettlementMode(mode) {
      voidSettlementMode = mode;
    },
    markSalePaid(paymentId, opts) {
      const sale = salesByPaymentId.get(paymentId);
      if (!sale) {
        throw new Error(`Mock Cielo sale not found: ${paymentId}`);
      }
      sale.Payment.Status = 2; // PaymentConfirmed
      if (sale.Payment.FraudAnalysis) {
        sale.Payment.FraudAnalysis.Status = 1; // Accept
        sale.Payment.FraudAnalysis.StatusDescription = "Accept";
      }
      if (opts?.amountCents !== undefined) {
        sale.Payment.Amount = opts.amountCents;
      }
      if (opts?.receivedDate) {
        sale.Payment.ReceivedDate = opts.receivedDate;
        sale.Payment.CapturedDate = opts.receivedDate;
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
      usedPaymentTokens.clear();
      sopTokenOutcomes.clear();
      voidByRequestId.clear();
      voidSettlementMode = "settled";
      requests.length = 0;
      issuedSopAccessTokens.length = 0;
      unusedSopAccessTokens.clear();
      sopAccessTokenSeq = 0;
      sopTokenTimingOverride = null;
      faults.createSale = { type: "none" };
      faults.getSale = { type: "none" };
      faults.queryByMerchantOrderId = { type: "none" };
      faults.voidSale = { type: "none" };
      faults.sopAccessToken = { type: "none" };
      faults.sopTokenize = { type: "none" };
      seq = 0;
    },
    async close() {
      await Promise.all([
        closeServer(apiServer),
        closeServer(queryServer),
        closeServer(sopServer),
      ]);
    },
  };
}
