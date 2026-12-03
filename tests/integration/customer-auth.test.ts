import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CUSTOMER_SECURE_SESSION_COOKIE_NAME } from "@/lib/auth-constants";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import {
  handleCustomerAuthRequest,
  requestCustomerPasswordReset,
  resetCustomerPassword,
  signInCustomer,
  signUpCustomer,
  verifyCustomerEmail,
} from "@/modules/identity/commands";
import { createCustomerAuth } from "@/modules/identity/customer-auth";
import { NORMALIZED_SIGNUP_MESSAGE } from "@/modules/identity/dto";
import { getCustomerActor } from "@/modules/identity/queries";
import { customerSession, customerUser } from "@/modules/identity/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import { resetDatabase } from "./helpers";
import { type IntegrationDbContext, setupIntegrationDb } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_SECRET = "test_customer_auth_secret_minimum_32_characters_long_01";
const TEST_FROM = "Santa Luzia <nao-responda@example.test>";

async function waitForEmailCount(
  transport: MemoryTransport,
  count: number,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (transport.sent.length < count && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  expect(transport.sent.length).toBeGreaterThanOrEqual(count);
}

function extractTokenFromText(text: string): string {
  const match = text.match(/[?&]token=([^\s&"']+)/);
  if (!match?.[1]) {
    throw new Error("Expected token query parameter in email text");
  }
  return decodeURIComponent(match[1]);
}

describe.skipIf(!hasDatabase)(
  "F1-03: customer auth realm (real Postgres)",
  () => {
    let ctx: IntegrationDbContext;

    beforeAll(async () => {
      ctx = await setupIntegrationDb();
    });

    beforeEach(async () => {
      await resetDatabase(ctx);
    });

    afterAll(async () => {
      if (ctx) {
        await ctx.cleanup();
      }
    });

    it("F1-03 AC-2: blocks sign-in before email verification with generic pending-verification message", async () => {
      const transport = new MemoryTransport();
      const auth = createCustomerAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
      });

      const email = "unverified.customer@example.test";
      const password = "SenhaForte!2026";

      const signUpRes = await signUpCustomer(
        { name: "Cliente Pendente", email, password, acceptTerms: true },
        { auth, db: ctx.appDb },
      );
      expect(isOk(signUpRes)).toBe(true);

      const signInRes = await signInCustomer(
        { email, password },
        { auth, db: ctx.appDb, headers: new Headers() },
      );
      expect(isErr(signInRes)).toBe(true);
      if (isErr(signInRes)) {
        expect(signInRes.error.code).toBe("EMAIL_NOT_VERIFIED");
        expect(signInRes.error.message).toContain("Confirme seu e-mail");
      }
    });

    it("F1-03 AC-3 & AC-3b: anti-enumeration on sign-up (Action and HTTP)", async () => {
      const transport = new MemoryTransport();
      const auth = createCustomerAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
      });

      const email = "existing.customer@example.test";
      const password = "SenhaForte!2026";

      const first = await signUpCustomer(
        { name: "Cliente Um", email, password, acceptTerms: true },
        { auth, db: ctx.appDb },
      );
      const second = await signUpCustomer(
        {
          name: "Cliente Dois",
          email: email.toUpperCase(),
          password,
          acceptTerms: true,
        },
        { auth, db: ctx.appDb },
      );

      expect(first).toEqual(second);

      // AC-3b: Direct HTTP calls to sign-up/email and forget-password are blocked with identical 404
      const httpExisting = await handleCustomerAuthRequest(
        new Request("http://127.0.0.1:3000/api/auth/customer/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "A", email, password }),
        }),
        { auth },
      );
      const httpNew = await handleCustomerAuthRequest(
        new Request("http://127.0.0.1:3000/api/auth/customer/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "B",
            email: "brand.new@example.test",
            password,
          }),
        }),
        { auth },
      );

      expect(httpExisting.status).toBe(404);
      expect(httpNew.status).toBe(404);
      expect(await httpExisting.text()).toBe(await httpNew.text());
    });

    it("F1-03 AC-4 & AC-7: password reset anti-enumeration, single-use token, session revocation, and zero PII/secret logs", async () => {
      const transport = new MemoryTransport();
      const logLines: string[] = [];
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          logLines.push(chunk.toString("utf8"));
          callback();
        },
      });
      const testLogger = createLogger({ level: "info", destination });

      const auth = createCustomerAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
        logger: testLogger,
      });

      const email = "reset.customer@example.test";
      const oldPassword = "OldPassword!2026";
      const newPassword = "NewPassword!2026";

      await signUpCustomer(
        {
          name: "Cliente Reset",
          email,
          password: oldPassword,
          acceptTerms: true,
        },
        { auth, db: ctx.appDb, logger: testLogger },
      );
      await waitForEmailCount(transport, 1);

      const verifyToken = extractTokenFromText(transport.sent[0]!.text);
      const verifyRes = await verifyCustomerEmail(
        { token: verifyToken },
        { auth, db: ctx.appDb, logger: testLogger },
      );
      expect(isOk(verifyRes)).toBe(true);

      // Sign in to create an active session
      const signInRes = await signInCustomer(
        { email, password: oldPassword },
        { auth, db: ctx.appDb, headers: new Headers(), logger: testLogger },
      );
      expect(isOk(signInRes)).toBe(true);
      const userId = isOk(signInRes) ? signInRes.value.userId : "";

      const sessionsBefore = await ctx.appDb
        .select()
        .from(customerSession)
        .where(eq(customerSession.userId, userId));
      expect(sessionsBefore.length).toBeGreaterThanOrEqual(1);

      // AC-4: Anti-enumeration on forgot-password
      const forgotExisting = await requestCustomerPasswordReset(
        { email },
        { auth, db: ctx.appDb, logger: testLogger },
      );
      const forgotMissing = await requestCustomerPasswordReset(
        { email: "nonexistent@example.test" },
        { auth, db: ctx.appDb, logger: testLogger },
      );
      expect(forgotExisting).toEqual(forgotMissing);

      await waitForEmailCount(transport, 2);
      const resetToken = extractTokenFromText(transport.sent[1]!.text);

      // First use succeeds
      const resetFirst = await resetCustomerPassword(
        { token: resetToken, newPassword },
        { auth, db: ctx.appDb, logger: testLogger },
      );
      expect(isOk(resetFirst)).toBe(true);

      // Second use fails (single-use token)
      const resetSecond = await resetCustomerPassword(
        { token: resetToken, newPassword: "AnotherPassword!2026" },
        { auth, db: ctx.appDb, logger: testLogger },
      );
      expect(isErr(resetSecond)).toBe(true);

      // Old sessions are revoked after password reset
      const sessionsAfter = await ctx.appDb
        .select()
        .from(customerSession)
        .where(eq(customerSession.userId, userId));
      expect(sessionsAfter).toHaveLength(0);

      // New password works, old password fails
      const oldSignIn = await signInCustomer(
        { email, password: oldPassword },
        { auth, db: ctx.appDb, headers: new Headers(), logger: testLogger },
      );
      expect(isErr(oldSignIn)).toBe(true);

      const newSignIn = await signInCustomer(
        { email, password: newPassword },
        { auth, db: ctx.appDb, headers: new Headers(), logger: testLogger },
      );
      expect(isOk(newSignIn)).toBe(true);

      // AC-7: Zero passwords, tokens, or emails in captured logs
      const allLogs = logLines.join("\n").toLowerCase();
      for (const secret of [
        email.toLowerCase(),
        oldPassword.toLowerCase(),
        newPassword.toLowerCase(),
        verifyToken.toLowerCase(),
        resetToken.toLowerCase(),
      ]) {
        expect(allLogs).not.toContain(secret);
      }
    });

    it("F1-03 AC-6: session cookie has HttpOnly, SameSite=Lax, Secure, and __Secure-slc prefix in production mode", async () => {
      const transport = new MemoryTransport();
      const prodAuth = createCustomerAuth({
        db: ctx.appDb,
        baseUrl: "https://santaluziafarmacias.com.br",
        secret: TEST_SECRET,
        useSecureCookies: true,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
      });

      const email = "cookie.customer@example.test";
      const password = "CookiePassword!2026";

      await signUpCustomer(
        { name: "Cliente Cookie", email, password, acceptTerms: true },
        { auth: prodAuth, db: ctx.appDb },
      );
      await waitForEmailCount(transport, 1);

      const verifyToken = extractTokenFromText(transport.sent[0]!.text);
      await verifyCustomerEmail(
        { token: verifyToken },
        { auth: prodAuth, db: ctx.appDb },
      );

      const response = await prodAuth.api.signInEmail({
        body: { email, password },
        asResponse: true,
      });

      expect(response.ok).toBe(true);
      const setCookie = response.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${CUSTOMER_SECURE_SESSION_COOKIE_NAME}=`);
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).toMatch(/;\s*Secure\b/i);
    });

    it("F1-08: compensates user creation when recordConsent fails and treats accepted_at IS NULL as unauthenticated", async () => {
      const transport = new MemoryTransport();
      const auth = createCustomerAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
      });

      // 1. Injected failure in recordConsent -> user must be deleted (compensation) and generic message returned
      const failedEmail = "consent.fail@example.test";
      const password = "ConsentFail!2026";
      const signUpRes = await signUpCustomer(
        { name: "Falha Aceite", email: failedEmail, password, acceptTerms: true },
        {
          auth,
          db: ctx.appDb,
          recordConsent: async () => {
            throw new Error("Simulated consent write failure");
          },
        },
      );

      expect(isOk(signUpRes)).toBe(true);
      if (isOk(signUpRes)) {
        expect(signUpRes.value.message).toBe(NORMALIZED_SIGNUP_MESSAGE);
      }

      const remainingUsers = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.email, failedEmail));
      expect(remainingUsers).toHaveLength(0);

      // 2. If a user exists with accepted_at IS NULL, both signInCustomer and getCustomerActor treat them as unauthenticated
      const noConsentEmail = "no.consent@example.test";
      await signUpCustomer(
        {
          name: "Sem Aceite",
          email: noConsentEmail,
          password,
          acceptTerms: true,
        },
        { auth, db: ctx.appDb },
      );
      await waitForEmailCount(transport, 2);
      const verifyToken = extractTokenFromText(
        transport.sent[transport.sent.length - 1]!.text,
      );
      await verifyCustomerEmail({ token: verifyToken }, { auth, db: ctx.appDb });

      // Simulate missing consent in DB
      await ctx.appDb
        .update(customerUser)
        .set({ acceptedAt: null })
        .where(eq(customerUser.email, noConsentEmail));

      // signInCustomer must reject and leave no active session
      const blockedSignIn = await signInCustomer(
        { email: noConsentEmail, password },
        { auth, db: ctx.appDb, headers: new Headers() },
      );
      expect(isErr(blockedSignIn)).toBe(true);
      if (isErr(blockedSignIn)) {
        expect(blockedSignIn.error.code).toBe("INVALID_CREDENTIALS");
      }

      // Even if a Better Auth session cookie existed, getCustomerActor must return null when accepted_at IS NULL
      const rawResponse = await auth.api.signInEmail({
        body: { email: noConsentEmail, password },
        asResponse: true,
      });
      const setCookie = rawResponse.headers.get("set-cookie") ?? "";
      const cookiePair = setCookie.split(";")[0] ?? "";
      const actor = await getCustomerActor({
        auth,
        db: ctx.appDb,
        headers: new Headers({ cookie: cookiePair }),
      });
      expect(actor).toBeNull();
    });
  },
);
