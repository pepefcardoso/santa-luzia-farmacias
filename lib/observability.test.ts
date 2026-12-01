import { describe, expect, it } from "vitest";
import {
  type ObservabilityEvent,
  beforeSendScrubPii,
  parseSentryDsn,
} from "./observability";

describe("lib/observability", () => {
  it("F0-10 AC-1: scrubs all PII fields, cookies, auth headers, query strings, and request bodies", () => {
    const syntheticEvent: ObservabilityEvent = {
      event_id: "0123456789abcdef0123456789abcdef",
      timestamp: "2026-07-15T12:00:00.000Z",
      level: "error",
      platform: "node",
      user: {
        id: "usr_synthetic_1",
        email: "cliente@example.com",
        ip_address: "203.0.113.10",
        username: "maria.silva",
      },
      request: {
        url: "https://staging.santaluziafarmacias.com.br/checkout?token=secret123",
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer synthetic-bearer-token",
          cookie: "session=synthetic-cookie",
        },
        cookies: { session: "synthetic-cookie" },
        data: {
          cpf: "00011122233",
          phone: "48999990000",
          address: "Rua Teste 100",
        },
      },
      extra: {
        orderId: "ord_123",
        customer: {
          email: "nested@example.com",
          phone: "48988887777",
          cpf: "99988877766",
          addressStreet: "Av Central 456",
        },
      },
    };

    const scrubbed = beforeSendScrubPii(syntheticEvent);
    const serialized = JSON.stringify(scrubbed);

    for (const forbidden of [
      "cliente@example.com",
      "203.0.113.10",
      "maria.silva",
      "secret123",
      "synthetic-bearer-token",
      "synthetic-cookie",
      "00011122233",
      "48999990000",
      "Rua Teste 100",
      "nested@example.com",
      "48988887777",
      "99988877766",
      "Av Central 456",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // Safe operational metadata is kept
    expect(scrubbed.user).toEqual({ id: "usr_synthetic_1" });
    expect(scrubbed.request?.url).toBe(
      "https://staging.santaluziafarmacias.com.br/checkout",
    );
    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(scrubbed.request?.data).toBeUndefined();
    expect(scrubbed.extra?.orderId).toBe("ord_123");
  });

  it("parses GlitchTip/Sentry DSNs into store endpoint", () => {
    expect(
      parseSentryDsn("https://abc123@glitchtip.santaluziafarmacias.com.br/1"),
    ).toEqual({
      endpoint: "https://glitchtip.santaluziafarmacias.com.br/api/1/store/",
      publicKey: "abc123",
    });
    expect(parseSentryDsn("not-a-url")).toBeNull();
  });
});
