import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins/two-factor";
import type { Logger } from "pino";
import {
  INTERNAL_CLIENT_IP_HEADER,
  STAFF_AUTH_BASE_PATH,
  STAFF_COOKIE_PREFIX,
} from "@/lib/auth-constants";
import { getDb } from "@/lib/db/client";
import type { AppDatabase } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { sendEmail } from "@/modules/notifications/commands";
import type { EmailTransport } from "@/modules/notifications/dto";
import { parseStaffAuthEnv } from "./env";
import {
  staffAccount,
  staffSession,
  staffTwoFactor,
  staffUser,
  staffVerification,
} from "./schema";

export const STAFF_SESSION_MAX_AGE_SECONDS = 60 * 60 * 12; // 12h absolute cap
const STAFF_SESSION_UPDATE_AGE_SECONDS = 60 * 60; // 1h

export interface CreateStaffAuthOptions {
  db?: AppDatabase;
  baseUrl?: string;
  secret?: string;
  useSecureCookies?: boolean;
  includeNextCookies?: boolean;
  emailTransport?: EmailTransport;
  emailFrom?: string;
  logger?: Logger;
}

export function createStaffAuth(options?: CreateStaffAuthOptions) {
  const envConfig =
    options?.secret && options?.baseUrl && options?.useSecureCookies !== undefined
      ? {
          baseUrl: options.baseUrl,
          secret: options.secret,
          useSecureCookies: options.useSecureCookies,
        }
      : parseStaffAuthEnv();

  const db = options?.db ?? getDb();
  const baseUrl = options?.baseUrl ?? envConfig.baseUrl;
  const secret = options?.secret ?? envConfig.secret;
  const useSecureCookies =
    options?.useSecureCookies ?? envConfig.useSecureCookies;
  const includeNextCookies = options?.includeNextCookies ?? true;
  const log = options?.logger ?? defaultLogger;

  return betterAuth({
    appName: "Santa Luzia Farmácias",
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        staff_user: staffUser,
        staff_session: staffSession,
        staff_account: staffAccount,
        staff_verification: staffVerification,
        staff_two_factor: staffTwoFactor,
      },
    }),
    baseURL: baseUrl,
    trustedOrigins: [baseUrl],
    basePath: STAFF_AUTH_BASE_PATH,
    secret,
    user: {
      modelName: "staff_user",
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "attendant",
          input: false,
        },
        active: {
          type: "boolean",
          required: false,
          defaultValue: true,
          input: false,
        },
        invitedBy: {
          type: "string",
          required: false,
          input: false,
        },
      },
    },
    session: {
      modelName: "staff_session",
      expiresIn: STAFF_SESSION_MAX_AGE_SECONDS,
      updateAge: STAFF_SESSION_UPDATE_AGE_SECONDS,
    },
    account: {
      modelName: "staff_account",
    },
    verification: {
      modelName: "staff_verification",
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        // Fire-and-forget so response timing never leaks account existence
        void sendEmail(
          {
            to: user.email,
            template: "staff.reset_password",
            data: {
              name: user.name,
              actionPath: `/admin/redefinir-senha?token=${encodeURIComponent(token)}`,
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
            { template: "staff.reset_password", actorId: user.id },
            "Async staff password reset email dispatch failed",
          );
        });
      },
    },
    advanced: {
      cookiePrefix: STAFF_COOKIE_PREFIX,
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
    plugins: [
      twoFactor({
        issuer: "Santa Luzia Farmácias",
        twoFactorTable: "staff_two_factor",
        skipVerificationOnEnable: false,
        backupCodeOptions: {
          amount: 8,
          storeBackupCodes: "encrypted",
        },
      }),
      ...(includeNextCookies ? [nextCookies()] : []),
    ],
  });
}

export type StaffAuthInstance = ReturnType<typeof createStaffAuth>;

let cachedStaffAuth: StaffAuthInstance | undefined;

export function getStaffAuth(): StaffAuthInstance {
  if (!cachedStaffAuth) {
    cachedStaffAuth = createStaffAuth();
  }
  return cachedStaffAuth;
}
