import { describe, expect, it } from "vitest";
import { assertNoSensitiveKeys, SensitivePayloadError } from "./audit";

describe("F1-01 AC-2: audit & domain event payload sanitization guard", () => {
  it("allows safe non-PII payloads", () => {
    expect(() =>
      assertNoSensitiveKeys({
        orderNumber: "SL-000001",
        status: "PAID",
        totalCents: 4990,
        items: [{ productId: "prod-1", qty: 2 }],
        metadata: { source: "checkout" },
      }),
    ).not.toThrow();
  });

  it("rejects top-level sensitive keys (email, phone, cpf, password, token, address, cep)", () => {
    const forbiddenPayloads: Array<Record<string, unknown>> = [
      { email: "x" },
      { phone: "48999990000" },
      { telefone: "48999990000" },
      { cpf: "00000000000" },
      { password: "secret" },
      { token: "abc" },
      { address: "Rua A" },
      { cep: "88701000" },
      { customerEmail: "x@example.com" },
    ];

    for (const payload of forbiddenPayloads) {
      expect(() => assertNoSensitiveKeys(payload)).toThrow(SensitivePayloadError);
    }
  });

  it("rejects nested sensitive keys inside objects and arrays", () => {
    expect(() =>
      assertNoSensitiveKeys({
        nested: { deep: { user_token: "123" } },
      }),
    ).toThrow(SensitivePayloadError);

    expect(() =>
      assertNoSensitiveKeys({
        entries: [{ ok: true }, { contact_phone: "48999990000" }],
      }),
    ).toThrow(SensitivePayloadError);
  });

  it("does not include sensitive values in the thrown error message", () => {
    const secretValue = "super-secret-value-999";
    try {
      assertNoSensitiveKeys({ email: secretValue });
      expect.unreachable("Expected SensitivePayloadError");
    } catch (err) {
      expect(err).toBeInstanceOf(SensitivePayloadError);
      expect((err as Error).message).not.toContain(secretValue);
    }
  });

  it("allows keys that only contain a sensitive substring", () => {
    expect(() =>
      assertNoSensitiveKeys({ exceptionCode: "E1", totalCents: 1500 }),
    ).not.toThrow();
  });

  it("rejects snake_case and Portuguese variants", () => {
    expect(() => assertNoSensitiveKeys({ e_mail: "x" })).toThrow(
      SensitivePayloadError,
    );
    expect(() => assertNoSensitiveKeys({ dataNascimento: "x" })).toThrow(
      SensitivePayloadError,
    );
  });

  it("rejects e-mail and formatted CPF values", () => {
    expect(() =>
      assertNoSensitiveKeys({ note: "joao@example.com" }),
    ).toThrow(SensitivePayloadError);
    expect(() =>
      assertNoSensitiveKeys({ note: "123.456.789-09" }),
    ).toThrow(SensitivePayloadError);
  });

  it("fails closed when nesting is too deep", () => {
    let deep: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 12; i++) {
      deep = { n: deep };
    }
    expect(() => assertNoSensitiveKeys(deep)).toThrow(SensitivePayloadError);
  });
});
