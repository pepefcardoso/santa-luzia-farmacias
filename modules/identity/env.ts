import "server-only";
import { z } from "zod";
import { parseRequiredEnv } from "@/lib/env";

export const customerAuthEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PUBLIC_APP_URL: z.url().default("http://localhost:3000"),
  AUTH_CUSTOMER_SECRET: z.string().min(32),
});

export interface CustomerAuthConfig {
  nodeEnv: "development" | "test" | "production";
  baseUrl: string;
  secret: string;
  useSecureCookies: boolean;
}

/**
 * Validates customer auth environment variables lazily (never at build/import time).
 */
export function parseCustomerAuthEnv(
  source?: Record<string, string | undefined>,
): CustomerAuthConfig {
  const parsed = parseRequiredEnv(customerAuthEnvSchema, source);

  return {
    nodeEnv: parsed.NODE_ENV,
    baseUrl: parsed.NEXT_PUBLIC_APP_URL,
    secret: parsed.AUTH_CUSTOMER_SECRET,
    useSecureCookies:
      parsed.NODE_ENV === "production" &&
      parsed.NEXT_PUBLIC_APP_URL.startsWith("https://"),
  };
}

export const staffAuthEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PUBLIC_APP_URL: z.url().default("http://localhost:3000"),
  AUTH_STAFF_SECRET: z.string().min(32),
});

export interface StaffAuthConfig {
  nodeEnv: "development" | "test" | "production";
  baseUrl: string;
  secret: string;
  useSecureCookies: boolean;
}

/**
 * Validates staff auth environment variables lazily (never at build/import time).
 */
export function parseStaffAuthEnv(
  source?: Record<string, string | undefined>,
): StaffAuthConfig {
  const parsed = parseRequiredEnv(staffAuthEnvSchema, source);

  return {
    nodeEnv: parsed.NODE_ENV,
    baseUrl: parsed.NEXT_PUBLIC_APP_URL,
    secret: parsed.AUTH_STAFF_SECRET,
    useSecureCookies:
      parsed.NODE_ENV === "production" &&
      parsed.NEXT_PUBLIC_APP_URL.startsWith("https://"),
  };
}
