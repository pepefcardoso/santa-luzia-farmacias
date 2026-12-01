import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "./logger";

describe("lib/logger", () => {
  it("F0-04 AC-2: redacts all required PII and secret fields", () => {
    const lines: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString("utf8"));
        callback();
      },
    });

    const log = createLogger({ level: "info", destination });

    const syntheticSecrets = {
      email: "cliente.teste@example.com",
      phone: "48999990000",
      cpf: "00011122233",
      password: "Password!Synthetic123",
      authorization: "Bearer synthetic-jwt-token",
      cookie: "session=synthetic-cookie-id",
      token: "synthetic-api-token",
      customer: {
        email: "nested@example.com",
        phone: "48988887777",
        cpf: "99988877766",
        addressStreet: "Rua Sintetica 123",
        addressZip: "88700-000",
      },
      orderId: "ord_synthetic_001",
    };

    log.info(syntheticSecrets, "synthetic order log");

    expect(lines.length).toBe(1);
    const raw = lines[0] ?? "";

    // No sensitive value may appear in the serialized JSON log
    for (const secret of [
      "cliente.teste@example.com",
      "48999990000",
      "00011122233",
      "Password!Synthetic123",
      "Bearer synthetic-jwt-token",
      "session=synthetic-cookie-id",
      "synthetic-api-token",
      "nested@example.com",
      "48988887777",
      "99988877766",
      "Rua Sintetica 123",
      "88700-000",
    ]) {
      expect(raw).not.toContain(secret);
    }

    // Non-sensitive operational metadata is preserved
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed.orderId).toBe("ord_synthetic_001");
    expect(parsed.email).toBe("[REDACTED]");
    expect(parsed.cpf).toBe("[REDACTED]");
    expect((parsed.customer as Record<string, unknown>).addressStreet).toBe(
      "[REDACTED]",
    );
  });
});
