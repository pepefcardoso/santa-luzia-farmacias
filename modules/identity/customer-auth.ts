import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import type { Logger } from "pino";
import {
  CUSTOMER_AUTH_BASE_PATH,
  CUSTOMER_COOKIE_PREFIX,
  INTERNAL_CLIENT_IP_HEADER,
} from "@/lib/auth-constants";
import { getDb } from "@/lib/db/client";
import type { AppDatabase } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { sendEmail } from "@/modules/notifications/commands";
import type { EmailTransport } from "@/modules/notifications/dto";
import { parseCustomerAuthEnv } from "./env";
import {
  customerAccount,
  customerSession,
  customerUser,
  customerVerification,
} from "./schema";

const FOURTEEN_DAYS_SECONDS = 60 * 60 * 24 * 14;
const ONE_DAY_SECONDS = 60 * 60 * 24;

export interface CreateCustomerAuthOptions {
  db?: AppDatabase;
  baseUrl?: string;
  secret?: string;
  useSecureCookies?: boolean;
  includeNextCookies?: boolean;
  emailTransport?: EmailTransport;
  emailFrom?: string;
  logger?: Logger;
}

export function createCustomerAuth(options?: CreateCustomerAuthOptions) {
  const envConfig =
    options?.secret && options?.baseUrl && options?.useSecureCookies !== undefined
      ? {
          baseUrl: options.baseUrl,
          secret: options.secret,
          useSecureCookies: options.useSecureCookies,
        }
      : parseCustomerAuthEnv();

  const db = options?.db ?? getDb();
  const baseUrl = options?.baseUrl ?? envConfig.baseUrl;
  const secret = options?.secret ?? envConfig.secret;
  const useSecureCookies =
    options?.useSecureCookies ?? envConfig.useSecureCookies;
  const includeNextCookies = options?.includeNextCookies ?? true;
  const log = options?.logger ?? defaultLogger;

  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        customer_user: customerUser,
        customer_session: customerSession,
        customer_account: customerAccount,
        customer_verification: customerVerification,
      },
    }),
    baseURL: baseUrl,
    trustedOrigins: [baseUrl],
    basePath: CUSTOMER_AUTH_BASE_PATH,
    secret,
    user: {
      modelName: "customer_user",
      additionalFields: {
        phone: {
          type: "string",
          required: false,
        },
        termsVersion: {
          type: "string",
          required: false,
          input: false,
        },
        privacyVersion: {
          type: "string",
          required: false,
          input: false,
        },
        acceptedAt: {
          type: "date",
          required: false,
          input: false,
        },
        anonymizedAt: {
          type: "date",
          required: false,
          input: false,
        },
      },
    },
    session: {
      modelName: "customer_session",
      expiresIn: FOURTEEN_DAYS_SECONDS,
      updateAge: ONE_DAY_SECONDS,
    },
    account: {
      modelName: "customer_account",
    },
    verification: {
      modelName: "customer_verification",
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        // Fire-and-forget so response timing never leaks account existence
        void sendEmail(
          {
            to: user.email,
            template: "auth.reset_password",
            data: {
              name: user.name,
              actionPath: `/conta/redefinir-senha?token=${encodeURIComponent(token)}`,
              expiresInMinutes: 60,
            },
          },
          {
            transport: options?.emailTransport,
            from: options?.emailFrom,
            baseUrl,
            logger: log,
          },
        ).catch(() => {
          log.error(
            { template: "auth.reset_password", actorId: user.id },
            "Async password reset email dispatch failed",
          );
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, token }) => {
        // Fire-and-forget so response timing never leaks account existence
        void sendEmail(
          {
            to: user.email,
            template: "auth.verify_email",
            data: {
              name: user.name,
              actionPath: `/conta/verificar-email?token=${encodeURIComponent(token)}`,
              expiresInMinutes: 60,
            },
          },
          {
            transport: options?.emailTransport,
            from: options?.emailFrom,
            baseUrl,
            logger: log,
          },
        ).catch(() => {
          log.error(
            { template: "auth.verify_email", actorId: user.id },
            "Async verification email dispatch failed",
          );
        });
      },
    },
    advanced: {
      cookiePrefix: CUSTOMER_COOKIE_PREFIX,
      useSecureCookies,
      ipAddress: {
        ipAddressHeaders: [INTERNAL_CLIENT_IP_HEADER],
      },
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      },
    },
    plugins: includeNextCookies ? [nextCookies()] : [],
  });
}

export type CustomerAuthInstance = ReturnType<typeof createCustomerAuth>;

let cachedCustomerAuth: CustomerAuthInstance | undefined;

export function getCustomerAuth(): CustomerAuthInstance {
  if (!cachedCustomerAuth) {
    cachedCustomerAuth = createCustomerAuth();
  }
  return cachedCustomerAuth;
}
