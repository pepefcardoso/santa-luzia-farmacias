import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface MockPagBankOrder {
  id: string;
  reference_id: string;
  created_at: string;
  notification_urls: string[];
  qr_codes: Array<{
    id: string;
    expiration_date: string;
    amount: { value: number };
    text: string;
    arrangements: string[];
  }>;
  charges: Array<{
    id: string;
    reference_id: string;
    status: string;
    created_at: string;
    paid_at?: string;
    amount: {
      value: number;
      currency: string;
      summary: { total: number; paid: number; refunded: number };
    };
    payment_response?: { code: string; message: string };
    payment_method: { type: string };
  }>;
}

export type MockPagBankFaultMode =
  | { type: "none" }
  | { type: "http"; status: number; body?: unknown; remaining?: number }
  | { type: "delay"; delayMs: number; remaining?: number }
  | { type: "invalid_json"; remaining?: number };

export interface MockPagBankServer {
  readonly baseUrl: string;
  readonly token: string;
  readonly requests: Array<{
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }>;
  setFault(
    target: "createOrder" | "getOrder" | "cancelCharge",
    fault: MockPagBankFaultMode,
  ): void;
  markOrderPaid(orderId: string, options?: { amountCents?: number; paidAt?: string }): MockPagBankOrder;
  setOrderChargeStatus(orderId: string, status: string): MockPagBankOrder;
  buildSignedWebhook(orderId: string): {
    rawBody: string;
    headers: Record<string, string>;
  };
  buildTamperedWebhook(orderId: string): {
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

function signWebhook(rawBody: string, token: string): string {
  return createHash("sha256")
    .update(`${token}-${rawBody}`, "utf8")
    .digest("hex");
}

/**
 * Local `node:http` PagBank Orders API test server (F3b-03).
 * Simulates `POST /orders`, `GET /orders/{id}`, `POST /charges/{id}/cancel`,
 * idempotency (`x-idempotency-key` / `reference_id`), fault injection, and
 * `x-authenticity-token` signed webhooks.
 */
export async function startMockPagBankServer(options?: {
  token?: string;
}): Promise<MockPagBankServer> {
  const token = options?.token ?? "pb_synthetic_test_token_do_not_use_in_prod";
  const ordersById = new Map<string, MockPagBankOrder>();
  const orderIdByIdempotencyKey = new Map<string, string>();
  const refundByIdempotencyKey = new Map<
    string,
    { id: string; status: string; amount: MockPagBankOrder["charges"][0]["amount"] }
  >();
  const requests: MockPagBankServer["requests"] = [];
  const faults: Record<
    "createOrder" | "getOrder" | "cancelCharge",
    MockPagBankFaultMode
  > = {
    createOrder: { type: "none" },
    getOrder: { type: "none" },
    cancelCharge: { type: "none" },
  };
  let seq = 0;

  async function applyFault(
    target: "createOrder" | "getOrder" | "cancelCharge",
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
      return { handled: true, status: 200, rawBody: "not-valid-json{{" };
    }
    if (fault.type === "http") {
      return {
        handled: true,
        status: fault.status,
        rawBody: JSON.stringify(
          fault.body ?? {
            error_messages: [
              { code: String(fault.status * 100), description: "simulated fault" },
            ],
          },
        ),
      };
    }
    return { handled: false };
  }

  const server: Server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    const rawBody = await readBody(req);
    requests.push({
      method,
      url,
      headers: { ...req.headers },
      body: rawBody,
    });

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${token}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error_messages: [{ code: "40100", description: "unauthorized" }],
        }),
      );
      return;
    }

    // POST /orders
    if (method === "POST" && url === "/orders") {
      const faultRes = await applyFault("createOrder");
      if (faultRes.handled) {
        res.writeHead(faultRes.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(faultRes.rawBody);
        return;
      }

      const body = JSON.parse(rawBody) as {
        reference_id?: string;
        customer?: { name?: string; email?: string; tax_id?: string };
        qr_codes?: Array<{
          amount?: { value?: number };
          expiration_date?: string;
        }>;
        notification_urls?: string[];
      };

      if (!body.customer?.tax_id) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error_messages: [
              {
                code: "40002",
                description: "must not be blank",
                parameter_name: "customer.tax_id",
              },
            ],
          }),
        );
        return;
      }

      const idempHeader = req.headers["x-idempotency-key"];
      const idempKey =
        (typeof idempHeader === "string" ? idempHeader : undefined) ??
        body.reference_id ??
        "";

      if (idempKey && orderIdByIdempotencyKey.has(idempKey)) {
        const existing = ordersById.get(orderIdByIdempotencyKey.get(idempKey)!);
        if (existing) {
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify(existing));
          return;
        }
      }

      seq += 1;
      const orderId = `ORDE_TEST_${String(seq).padStart(6, "0")}`;
      const qrId = `QRCO_TEST_${String(seq).padStart(6, "0")}`;
      const amountValue = body.qr_codes?.[0]?.amount?.value ?? 0;
      const expirationDate =
        body.qr_codes?.[0]?.expiration_date ??
        new Date(Date.now() + 30 * 60_000).toISOString();

      const order: MockPagBankOrder = {
        id: orderId,
        reference_id: body.reference_id ?? orderId,
        created_at: new Date().toISOString(),
        notification_urls: body.notification_urls ?? [],
        qr_codes: [
          {
            id: qrId,
            expiration_date: expirationDate,
            amount: { value: amountValue },
            text: `00020101021226850014br.gov.bcb.pix2563sandbox.pagseguro.com/pix/v2/${qrId}5204000053039865405${(
              amountValue / 100
            ).toFixed(2)}5802BR5918SANTA LUZIA FARMAC6007TUBARAO62070503***6304MOCK`,
            arrangements: ["PIX"],
          },
        ],
        charges: [],
      };

      ordersById.set(orderId, order);
      if (idempKey) {
        orderIdByIdempotencyKey.set(idempKey, orderId);
      }

      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(order));
      return;
    }

    // GET /orders/:orderId
    const getOrderMatch = method === "GET" ? url.match(/^\/orders\/([^/?]+)$/) : null;
    if (getOrderMatch) {
      const faultRes = await applyFault("getOrder");
      if (faultRes.handled) {
        res.writeHead(faultRes.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(faultRes.rawBody);
        return;
      }

      const orderId = decodeURIComponent(getOrderMatch[1]!);
      const order = ordersById.get(orderId);
      if (!order) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error_messages: [{ code: "40400", description: "order not found" }],
          }),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(order));
      return;
    }

    // POST /charges/:chargeId/cancel
    const cancelMatch =
      method === "POST" ? url.match(/^\/charges\/([^/?]+)\/cancel$/) : null;
    if (cancelMatch) {
      const faultRes = await applyFault("cancelCharge");
      if (faultRes.handled) {
        res.writeHead(faultRes.status ?? 500, {
          "Content-Type": "application/json",
        });
        res.end(faultRes.rawBody);
        return;
      }

      const chargeId = decodeURIComponent(cancelMatch[1]!);
      const idempHeader = req.headers["x-idempotency-key"];
      const idempKey = typeof idempHeader === "string" ? idempHeader : "";
      if (idempKey && refundByIdempotencyKey.has(idempKey)) {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify(refundByIdempotencyKey.get(idempKey)));
        return;
      }

      const body = JSON.parse(rawBody) as { amount?: { value?: number } };
      let targetCharge: MockPagBankOrder["charges"][0] | undefined;
      for (const order of ordersById.values()) {
        const found = order.charges.find((c) => c.id === chargeId);
        if (found) {
          targetCharge = found;
          break;
        }
      }

      if (!targetCharge) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error_messages: [{ code: "40400", description: "charge not found" }],
          }),
        );
        return;
      }

      const refundValue = body.amount?.value ?? targetCharge.amount.value;
      targetCharge.amount.summary.refunded += refundValue;
      if (targetCharge.amount.summary.refunded >= targetCharge.amount.value) {
        targetCharge.status = "CANCELED";
      }

      const responsePayload = {
        id: targetCharge.id,
        reference_id: targetCharge.reference_id,
        status: targetCharge.status,
        amount: targetCharge.amount,
      };
      if (idempKey) {
        refundByIdempotencyKey.set(idempKey, responsePayload);
      }

      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(responsePayload));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error_messages: [{ code: "40400" }] }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  function buildSignedWebhookFn(orderId: string) {
    const order = ordersById.get(orderId);
    if (!order) throw new Error(`Mock PagBank order not found: ${orderId}`);
    const rawBody = JSON.stringify(order);
    return {
      rawBody,
      headers: {
        "content-type": "application/json",
        "x-authenticity-token": signWebhook(rawBody, token),
      },
    };
  }

  return {
    baseUrl,
    token,
    requests,
    setFault(target, fault) {
      faults[target] = fault;
    },
    markOrderPaid(orderId, opts) {
      const order = ordersById.get(orderId);
      if (!order) throw new Error(`Mock PagBank order not found: ${orderId}`);
      const value = opts?.amountCents ?? order.qr_codes[0]?.amount.value ?? 0;
      const paidAt = opts?.paidAt ?? new Date().toISOString();
      const chargeId = `CHAR_TEST_${orderId.replace(/^ORDE_/, "")}`;
      order.charges = [
        {
          id: chargeId,
          reference_id: order.reference_id,
          status: "PAID",
          created_at: order.created_at,
          paid_at: paidAt,
          amount: {
            value,
            currency: "BRL",
            summary: { total: value, paid: value, refunded: 0 },
          },
          payment_response: { code: "20000", message: "SUCESSO" },
          payment_method: { type: "PIX" },
        },
      ];
      return order;
    },
    setOrderChargeStatus(orderId, status) {
      const order = ordersById.get(orderId);
      if (!order) throw new Error(`Mock PagBank order not found: ${orderId}`);
      const value = order.qr_codes[0]?.amount.value ?? 0;
      const chargeId = `CHAR_TEST_${orderId.replace(/^ORDE_/, "")}`;
      order.charges = [
        {
          id: chargeId,
          reference_id: order.reference_id,
          status,
          created_at: order.created_at,
          amount: {
            value,
            currency: "BRL",
            summary: {
              total: value,
              paid: status === "PAID" ? value : 0,
              refunded: 0,
            },
          },
          payment_method: { type: "PIX" },
        },
      ];
      return order;
    },
    buildSignedWebhook: buildSignedWebhookFn,
    buildTamperedWebhook(orderId) {
      const valid = buildSignedWebhookFn(orderId);
      // Tamper raw body after signing (simulates body modification in transit)
      const tamperedBody = valid.rawBody.replace('"PAID"', '"PAID" ');
      return {
        rawBody: tamperedBody === valid.rawBody ? `${valid.rawBody} ` : tamperedBody,
        headers: valid.headers,
      };
    },
    reset() {
      ordersById.clear();
      orderIdByIdempotencyKey.clear();
      refundByIdempotencyKey.clear();
      requests.length = 0;
      faults.createOrder = { type: "none" };
      faults.getOrder = { type: "none" };
      faults.cancelCharge = { type: "none" };
      seq = 0;
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
