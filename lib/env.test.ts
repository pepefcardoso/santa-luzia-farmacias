import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  EnvValidationError,
  isLocalE2eBootBypass,
  parseEnv,
  parseRequiredEnv,
  validateProductionBootEnv,
} from "./env";

const VALID_FIELD_KEY = Buffer.alloc(32, 7).toString("base64");
const VALID_PROD_ENV: Record<string, string> = {
  NODE_ENV: "production",
  NEXT_PUBLIC_APP_URL: "https://santaluziafarmacias.com.br",
  DATABASE_URL: "postgres://app:synthetic@db:5432/santaluzia",
  AUTH_CUSTOMER_SECRET: "a".repeat(32),
  AUTH_STAFF_SECRET: "b".repeat(32),
  ORDER_ACCESS_COOKIE_SECRET: "c".repeat(32),
  FIELD_ENCRYPTION_KEY: VALID_FIELD_KEY,
  MAIL_FROM: "Santa Luzia <nao-responda@mail.santaluziafarmacias.com.br>",
  SMTP_HOST: "email-smtp.sa-east-1.amazonaws.com",
  SMTP_PORT: "587",
  SMTP_USER: "AKIA_SYNTHETIC_SMTP_USER",
  SMTP_PASS: "SYNTHETIC_SMTP_PASSWORD",
};

describe("lib/env", () => {
  it("parses valid environment with defaults and defaults CSP_MODE to enforce", () => {
    const parsed = parseEnv({});
    expect(parsed.NODE_ENV).toBe("development");
    expect(parsed.NEXT_PUBLIC_APP_URL).toBe("http://localhost:3000");
    expect(parsed.LOG_LEVEL).toBe("info");
    expect(parsed.CSP_MODE).toBe("enforce");
  });

  it("F0-04 AC-1: lists invalid variable names without ever exposing values", () => {
    const secretValue = "super-secret-value-never-leak-999";
    let caught: unknown;
    try {
      parseEnv({
        NEXT_PUBLIC_APP_URL: secretValue,
        LOG_LEVEL: "not-a-valid-level",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvValidationError);
    const err = caught as EnvValidationError;
    expect(err.invalidKeys).toEqual(["LOG_LEVEL", "NEXT_PUBLIC_APP_URL"]);
    expect(err.message).toContain("NEXT_PUBLIC_APP_URL");
    expect(err.message).toContain("LOG_LEVEL");
    expect(err.message).not.toContain(secretValue);
    expect(err.message).not.toContain("not-a-valid-level");
  });

  it("F0-04 AC-1: fails fast when a required variable is missing", () => {
    const requiredSchema = z.object({
      DATABASE_URL: z.string().min(1),
    });

    expect(() => parseRequiredEnv(requiredSchema, {})).toThrowError(
      EnvValidationError,
    );
    try {
      parseRequiredEnv(requiredSchema, {});
    } catch (error) {
      expect((error as EnvValidationError).invalidKeys).toEqual(["DATABASE_URL"]);
    }
  });

  it("WS1: validateProductionBootEnv accepts a complete production env and defaults CSP_MODE to enforce", () => {
    const parsed = validateProductionBootEnv(VALID_PROD_ENV);
    expect(parsed).not.toBeNull();
    expect(parsed?.CSP_MODE).toBe("enforce");
    expect(parsed?.SMTP_PORT).toBe(587);
  });

  it("WS1: validateProductionBootEnv is a no-op outside production", () => {
    expect(validateProductionBootEnv({ NODE_ENV: "development" })).toBeNull();
    expect(validateProductionBootEnv({ NODE_ENV: "test" })).toBeNull();
  });

  it("WS1: validateProductionBootEnv allows unauthenticated SMTP relays without SMTP_USER/SMTP_PASS", () => {
    const envCopy = { ...VALID_PROD_ENV };
    delete envCopy.SMTP_USER;
    delete envCopy.SMTP_PASS;
    const parsed = validateProductionBootEnv(envCopy);
    expect(parsed).not.toBeNull();
    expect(parsed?.SMTP_USER).toBeUndefined();
    expect(parsed?.SMTP_PASS).toBeUndefined();
  });

  it("WS1: validateProductionBootEnv refuses production boot when any required secret, DB, HTTPS URL, or SMTP var is missing", () => {
    const requiredKeys = [
      "AUTH_CUSTOMER_SECRET",
      "AUTH_STAFF_SECRET",
      "ORDER_ACCESS_COOKIE_SECRET",
      "FIELD_ENCRYPTION_KEY",
      "DATABASE_URL",
      "NEXT_PUBLIC_APP_URL",
      "MAIL_FROM",
      "SMTP_HOST",
      "SMTP_PORT",
    ] as const;

    for (const key of requiredKeys) {
      const envCopy = { ...VALID_PROD_ENV };
      delete envCopy[key];
      let caught: unknown;
      try {
        validateProductionBootEnv(envCopy);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EnvValidationError);
      expect((caught as EnvValidationError).invalidKeys).toContain(key);
    }
  });

  it("WS1: isLocalE2eBootBypass only allows exact loopback hostnames and rejects spoofed subdomains", () => {
    expect(
      isLocalE2eBootBypass({
        FAKE_PAYMENT_ALLOW_LOCAL_E2E: "true",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000",
      }),
    ).toBe(true);
    expect(
      isLocalE2eBootBypass({
        FAKE_PAYMENT_ALLOW_LOCAL_E2E: "true",
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      }),
    ).toBe(true);
    expect(
      isLocalE2eBootBypass({
        FAKE_PAYMENT_ALLOW_LOCAL_E2E: "true",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1.attacker.example",
      }),
    ).toBe(false);
    expect(
      isLocalE2eBootBypass({
        FAKE_PAYMENT_ALLOW_LOCAL_E2E: "false",
        NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3000",
      }),
    ).toBe(false);
  });

  it("WS1: validateProductionBootEnv rejects non-HTTPS NEXT_PUBLIC_APP_URL in production", () => {
    let caught: unknown;
    try {
      validateProductionBootEnv({
        ...VALID_PROD_ENV,
        NEXT_PUBLIC_APP_URL: "http://santaluziafarmacias.com.br",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    expect((caught as EnvValidationError).invalidKeys).toEqual([
      "NEXT_PUBLIC_APP_URL",
    ]);
  });
});
