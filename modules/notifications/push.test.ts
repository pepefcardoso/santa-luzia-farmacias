import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildNewOrderPushPayload,
  MAX_PUSH_SUBSCRIPTIONS_PER_STAFF,
  orderPushJobPayloadSchema,
  pushSubscriptionInputSchema,
  selectSubscriptionsToEvict,
  unsubscribePushInputSchema,
} from "./dto";
import { parseVapidEnv } from "./env";
import { isSubscriptionGoneError } from "./push";

function makeSyntheticVapidEnv() {
  return {
    VAPID_PUBLIC_KEY: randomBytes(65).toString("base64url"),
    VAPID_PRIVATE_KEY: randomBytes(32).toString("base64url"),
    VAPID_SUBJECT: "mailto:contato@exemplo.test",
  };
}

describe("F3a-08 Staff Web Push (unit)", () => {
  it("validates pushSubscriptionInputSchema (HTTPS, key format, size limits)", () => {
    const valid = pushSubscriptionInputSchema.safeParse({
      endpoint: "https://push.example.test/v2/sub/abc123",
      keys: {
        p256dh: randomBytes(65).toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    });
    expect(valid.success).toBe(true);

    // Rejects HTTP (non-HTTPS)
    const httpEndpoint = pushSubscriptionInputSchema.safeParse({
      endpoint: "http://push.example.test/v2/sub/abc123",
      keys: {
        p256dh: randomBytes(65).toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    });
    expect(httpEndpoint.success).toBe(false);

    // Rejects oversized endpoint (> 2048 chars)
    const hugeEndpoint = pushSubscriptionInputSchema.safeParse({
      endpoint: `https://push.example.test/${"a".repeat(2050)}`,
      keys: {
        p256dh: randomBytes(65).toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    });
    expect(hugeEndpoint.success).toBe(false);

    // Rejects invalid key chars
    const badKey = pushSubscriptionInputSchema.safeParse({
      endpoint: "https://push.example.test/v2/sub/abc123",
      keys: {
        p256dh: "not valid base64 with spaces!!",
        auth: randomBytes(16).toString("base64url"),
      },
    });
    expect(badKey.success).toBe(false);

    // Unsubscribe schema accepts optional HTTPS endpoint or empty object
    expect(unsubscribePushInputSchema.safeParse({}).success).toBe(true);
    expect(
      unsubscribePushInputSchema.safeParse({
        endpoint: "https://push.example.test/v2/sub/abc123",
      }).success,
    ).toBe(true);
    expect(
      unsubscribePushInputSchema.safeParse({
        endpoint: "http://insecure.example.test/sub",
      }).success,
    ).toBe(false);
  });

  it("F3a-08 AC-2: buildNewOrderPushPayload produces strict PII-free payload shape", () => {
    const payload = buildNewOrderPushPayload({
      orderNumber: "SL-000123",
      unitName: "Unidade KM 60",
    });

    expect(Object.keys(payload).sort()).toEqual(["body", "title", "url"]);
    expect(payload).toEqual({
      title: "Novo pedido SL-000123",
      body: "Unidade KM 60",
      url: "/admin/pedidos",
    });

    // Job payload schema strictly accepts only UUIDs (orderId, unitId) and rejects extra PII keys
    expect(
      orderPushJobPayloadSchema.safeParse({
        orderId: "11111111-1111-4111-8111-111111111111",
        unitId: "22222222-2222-4222-8222-222222222222",
      }).success,
    ).toBe(true);

    expect(
      orderPushJobPayloadSchema.safeParse({
        orderId: "11111111-1111-4111-8111-111111111111",
        unitId: "22222222-2222-4222-8222-222222222222",
        contactName: "Maria Silva",
      }).success,
    ).toBe(false);
  });

  it("enforces max 5 subscriptions per staff member by selecting oldest for eviction", () => {
    expect(MAX_PUSH_SUBSCRIPTIONS_PER_STAFF).toBe(5);

    const five = Array.from({ length: 5 }, (_, i) => ({
      id: `sub-${i + 1}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 10, i, 0)),
    }));
    expect(selectSubscriptionsToEvict(five)).toEqual([]);

    const seven = [
      { id: "sub-5", createdAt: new Date(Date.UTC(2026, 0, 1, 10, 5, 0)) },
      { id: "sub-1", createdAt: new Date(Date.UTC(2026, 0, 1, 10, 1, 0)) },
      { id: "sub-7", createdAt: new Date(Date.UTC(2026, 0, 1, 10, 7, 0)) },
      { id: "sub-2", createdAt: new Date(Date.UTC(2026, 0, 1, 10, 2, 0)) },
      { id: "sub-6", createdAt: new Date(Date.UTC(2026, 0, 1, 10, 6, 0)) },
      { id: "sub-3", createdAt: new Date(Date.UTC(2026, 0, 1, 10, 3, 0)) },
      { id: "sub-4", createdAt: new Date(Date.UTC(2026, 0, 1, 10, 4, 0)) },
    ];
    expect(selectSubscriptionsToEvict(seven)).toEqual(["sub-1", "sub-2"]);
  });

  it("F3a-08 AC-4: parseVapidEnv lazily validates all 3 VAPID variables and returns null when incomplete or invalid", () => {
    const valid = makeSyntheticVapidEnv();
    expect(parseVapidEnv(valid)).toEqual({
      publicKey: valid.VAPID_PUBLIC_KEY,
      privateKey: valid.VAPID_PRIVATE_KEY,
      subject: valid.VAPID_SUBJECT,
    });

    // Missing any variable -> null
    expect(parseVapidEnv({})).toBeNull();
    expect(
      parseVapidEnv({
        VAPID_PUBLIC_KEY: valid.VAPID_PUBLIC_KEY,
        VAPID_PRIVATE_KEY: valid.VAPID_PRIVATE_KEY,
      }),
    ).toBeNull();

    // Invalid key length -> null
    expect(
      parseVapidEnv({
        ...valid,
        VAPID_PUBLIC_KEY: "too-short",
      }),
    ).toBeNull();

    // Invalid subject protocol -> null
    expect(
      parseVapidEnv({
        ...valid,
        VAPID_SUBJECT: "http://insecure.example.test",
      }),
    ).toBeNull();
  });

  it("F3a-08 AC-3: classifies HTTP 404 and 410 as expired/gone subscriptions", () => {
    expect(isSubscriptionGoneError({ statusCode: 410 })).toBe(true);
    expect(isSubscriptionGoneError({ statusCode: 404 })).toBe(true);
    expect(isSubscriptionGoneError({ statusCode: 429 })).toBe(false);
    expect(isSubscriptionGoneError({ statusCode: 503 })).toBe(false);
    expect(isSubscriptionGoneError(new Error("network"))).toBe(false);
  });
});
