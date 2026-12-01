import { describe, expect, it } from "vitest";
import { z } from "zod";
import { EnvValidationError, parseEnv, parseRequiredEnv } from "./env";

describe("lib/env", () => {
  it("parses valid environment with defaults", () => {
    const parsed = parseEnv({});
    expect(parsed.NODE_ENV).toBe("development");
    expect(parsed.NEXT_PUBLIC_APP_URL).toBe("http://localhost:3000");
    expect(parsed.LOG_LEVEL).toBe("info");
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
});
