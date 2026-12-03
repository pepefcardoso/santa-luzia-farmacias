import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import * as OTPAuth from "otpauth";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { auditLog, rateLimit } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { isErr, isOk, ok } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import {
  acceptStaffInvitation,
  createStaffInvitation,
  deactivateStaffUser,
  handleStaffAuthRequest,
  requestStaffPasswordReset,
  resetStaffPassword,
  revokeStaffInvitation,
  signInStaff,
  startStaffTotpSetup,
  verifyStaffTwoFactor,
  withStaffAction,
} from "@/modules/identity/commands";
import {
  ANON_ACTOR,
  getStaffActor,
  getStaffSessionState,
  type Actor,
} from "@/modules/identity/queries";
import {
  staffSession,
  staffTwoFactor,
  staffUser,
} from "@/modules/identity/schema";
import { createStaffAuth } from "@/modules/identity/staff-auth";
import { MemoryTransport } from "@/modules/notifications/transport";
import { createAdminInvitation } from "@/scripts/create-admin";
import { getSeededUnit, resetDatabase } from "./helpers";
import { expectForbidden } from "./idor";
import { type IntegrationDbContext, setupIntegrationDb } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_STAFF_SECRET =
  "test_staff_auth_secret_minimum_32_characters_long_02";
const TEST_FROM = "Santa Luzia <nao-responda@example.test>";

const TEST_ADMIN_ACTOR: Actor = {
  realm: "staff",
  id: "admin-actor-1",
  name: "Admin Teste",
  email: "admin.actor@example.test",
  role: "admin",
  unitIds: [],
  isAdmin: true,
};

function extractCookieHeader(response: Response): string {
  const setCookies = response.headers.getSetCookie();
  return setCookies
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

function generateTotp(totpURI: string): string {
  const totp = OTPAuth.URI.parse(totpURI);
  return totp.generate();
}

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
  "F1-04 & F1-05: staff auth realm, mandatory 2FA, lockouts, and authorization wrappers (real Postgres)",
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

    it("F1-04 AC-2, AC-3, AC-6, AC-8 & 12h absolute cap: full 2FA lifecycle, backup code single-use, encryption at rest, deactivation, and zero PII/secrets in logs", async () => {
      const transport = new MemoryTransport();
      const logLines: string[] = [];
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          logLines.push(chunk.toString("utf8"));
          callback();
        },
      });
      const testLogger = createLogger({ level: "info", destination });
      const t0 = createFixedClock("2026-12-01T10:00:00.000Z");

      const auth = createStaffAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
        logger: testLogger,
      });

      const email = "gerente.teste@example.test";
      const password = "StaffPassword!2026";

      // 1. Create invitation & accept
      const invRes = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email, role: "manager", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          logger: testLogger,
          secret: TEST_STAFF_SECRET,
          emailTransport: transport,
          emailFrom: TEST_FROM,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      expect(isOk(invRes)).toBe(true);
      const token = isOk(invRes) ? invRes.value.token : "";

      const acceptRes = await acceptStaffInvitation(
        { token, name: "Gerente Teste", password },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          logger: testLogger,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(isOk(acceptRes)).toBe(true);
      const staffId = isOk(acceptRes) ? acceptRes.value.userId : "";

      // Obtain initial restricted session cookie (2FA not yet enabled)
      const initialSignIn = await auth.api.signInEmail({
        body: { email, password },
        asResponse: true,
      });
      const restrictedCookie = extractCookieHeader(initialSignIn);
      expect(restrictedCookie).toContain("sls.session_token=");

      // AC-2: Before 2FA enrollment, getStaffSessionState is needs_2fa_enrollment and getStaffActor is null
      const pre2faState = await getStaffSessionState({
        auth,
        db: ctx.appDb,
        headers: new Headers({ cookie: restrictedCookie }),
        clock: t0,
      });
      expect(pre2faState.status).toBe("needs_2fa_enrollment");
      expect(
        await getStaffActor({
          auth,
          db: ctx.appDb,
          headers: new Headers({ cookie: restrictedCookie }),
          clock: t0,
        }),
      ).toBeNull();

      // F1-05 AC-3: withStaffAction denies unauthenticated and needs_2fa_enrollment
      const guardedAction = withStaffAction(
        "stock.edit",
        z.object({ unitId: z.uuid() }),
        async ({ input }) => ok({ updated: input.unitId }),
        {
          getUnitId: (i) => i.unitId,
          deps: {
            auth,
            db: ctx.appDb,
            headers: new Headers({ cookie: restrictedCookie }),
            clock: t0,
            logger: testLogger,
          },
        },
      );
      const km60 = await getSeededUnit(ctx, "km60");
      const pendingAttempt = await guardedAction({ unitId: km60.id });
      expect(isErr(pendingAttempt)).toBe(true);
      if (isErr(pendingAttempt)) {
        expect(pendingAttempt.error.code).toBe("FORBIDDEN");
      }

      const unauthAction = withStaffAction(
        "stock.edit",
        z.object({ unitId: z.uuid() }),
        async ({ input }) => ok({ updated: input.unitId }),
        {
          getUnitId: (i) => i.unitId,
          deps: {
            auth,
            db: ctx.appDb,
            headers: new Headers(),
            clock: t0,
            logger: testLogger,
          },
        },
      );
      const unauthAttempt = await unauthAction({ unitId: km60.id });
      expect(isErr(unauthAttempt)).toBe(true);
      if (isErr(unauthAttempt)) {
        expect(unauthAttempt.error.code).toBe("UNAUTHENTICATED");
      }

      // F1-05 AC-8: startStaffTotpSetup ignores any form staffId and only touches the session user
      const victimInv = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email: "victim.2fa@example.test", role: "attendant", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      const victimAccept = await acceptStaffInvitation(
        {
          token: isOk(victimInv) ? victimInv.value.token : "",
          name: "Vitima 2FA",
          password: "VictimPassword!2026",
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      const victimId = isOk(victimAccept) ? victimAccept.value.userId : "";

      const forged2faSetup = await startStaffTotpSetup(
        {
          password,
          staffId: victimId,
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers({ cookie: restrictedCookie }),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(isOk(forged2faSetup)).toBe(true);

      const victimTwoFactorRows = await ctx.appDb
        .select()
        .from(staffTwoFactor)
        .where(eq(staffTwoFactor.userId, victimId));
      expect(victimTwoFactorRows).toHaveLength(0);

      // 2. Enable TOTP & verify encrypted at rest (AC-8)
      const enableRes = await auth.api.enableTwoFactor({
        headers: new Headers({ cookie: restrictedCookie }),
        body: { password },
      });
      const totpURI =
        "totpURI" in enableRes && typeof enableRes.totpURI === "string"
          ? enableRes.totpURI
          : "";
      const backupCodes =
        "backupCodes" in enableRes && Array.isArray(enableRes.backupCodes)
          ? enableRes.backupCodes
          : [];
      expect(totpURI).toContain("otpauth://totp/");
      expect(backupCodes).toHaveLength(8);

      const plainSecret = new URL(totpURI).searchParams.get("secret") ?? "";
      const [tfRow] = await ctx.appDb
        .select()
        .from(staffTwoFactor)
        .where(eq(staffTwoFactor.userId, staffId))
        .limit(1);
      expect(tfRow).toBeDefined();
      expect(tfRow!.secret).not.toBe(plainSecret);
      expect(tfRow!.backupCodes).not.toContain(backupCodes[0]!);

      // Confirm TOTP setup
      const totpCode = generateTotp(totpURI);
      const confirmResponse = await auth.api.verifyTOTP({
        headers: new Headers({ cookie: restrictedCookie }),
        body: { code: totpCode },
        asResponse: true,
      });
      expect(confirmResponse.ok).toBe(true);
      const fullSessionCookie =
        extractCookieHeader(confirmResponse) || restrictedCookie;

      // Now getStaffActor returns the authenticated actor
      const actor = await getStaffActor({
        auth,
        db: ctx.appDb,
        headers: new Headers({ cookie: fullSessionCookie }),
        clock: t0,
      });
      expect(actor?.id).toBe(staffId);
      expect(actor?.role).toBe("manager");

      // Absolute 12h session cap (clock = createdAt + 12h + 5s -> rejected)
      const after12h = createFixedClock(
        new Date(Date.now() + 12 * 60 * 60 * 1_000 + 5_000).toISOString(),
      );
      expect(
        await getStaffActor({
          auth,
          db: ctx.appDb,
          headers: new Headers({ cookie: fullSessionCookie }),
          clock: after12h,
        }),
      ).toBeNull();

      // 3. New sign-in with 2FA enabled yields partial cookie (AC-2), NOT usable session
      const loginStep1 = await auth.api.signInEmail({
        body: { email, password },
        asResponse: true,
      });
      const partialCookie = extractCookieHeader(loginStep1);
      expect(partialCookie).toContain("sls.two_factor=");
      expect(
        await getStaffActor({
          auth,
          db: ctx.appDb,
          headers: new Headers({ cookie: partialCookie }),
          clock: t0,
        }),
      ).toBeNull();

      // AC-3: Backup code works once, second attempt fails
      const firstBackup = await auth.api.verifyBackupCode({
        headers: new Headers({ cookie: partialCookie }),
        body: { code: backupCodes[0]! },
        asResponse: true,
      });
      expect(firstBackup.ok).toBe(true);
      const backupSessionCookie = extractCookieHeader(firstBackup);
      expect(
        (
          await getStaffActor({
            auth,
            db: ctx.appDb,
            headers: new Headers({ cookie: backupSessionCookie }),
            clock: t0,
          })
        )?.id,
      ).toBe(staffId);

      // Reusing the same backup code on a new login fails
      const loginAgain = await auth.api.signInEmail({
        body: { email, password },
        asResponse: true,
      });
      const partialCookie2 = extractCookieHeader(loginAgain);
      await expect(
        auth.api.verifyBackupCode({
          headers: new Headers({ cookie: partialCookie2 }),
          body: { code: backupCodes[0]! },
        }),
      ).rejects.toThrow();

      // AC-6: Deactivating staff user immediately invalidates session on next check
      await deactivateStaffUser(TEST_ADMIN_ACTOR, staffId, {
        db: ctx.appDb,
        logger: testLogger,
        clock: t0,
      });
      expect(
        await getStaffActor({
          auth,
          db: ctx.appDb,
          headers: new Headers({ cookie: backupSessionCookie }),
          clock: t0,
        }),
      ).toBeNull();

      // AC-8: Neither logs nor audit_log contain email, password, TOTP secret, or backup codes
      const auditRows = await ctx.appDb.select().from(auditLog);
      const combined = [...logLines, JSON.stringify(auditRows)]
        .join("\n")
        .toLowerCase();

      for (const secret of [
        email.toLowerCase(),
        password.toLowerCase(),
        plainSecret.toLowerCase(),
        backupCodes[0]!.toLowerCase(),
        token.toLowerCase(),
      ]) {
        expect(combined).not.toContain(secret);
      }
    });

    it("F1-04 AC-10: 5 failed TOTP/backup codes lock out 2FA verification even when the 6th code is valid (fixed clock)", async () => {
      const t0 = createFixedClock("2026-12-01T15:00:00.000Z");
      const auth = createStaffAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
      });

      const email = "bruteforce2fa@example.test";
      const password = "StaffPassword!2026";

      const inv = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email, role: "admin", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      await acceptStaffInvitation(
        {
          token: isOk(inv) ? inv.value.token : "",
          name: "Admin 2FA",
          password,
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );

      const initialSignIn = await auth.api.signInEmail({
        body: { email, password },
        asResponse: true,
      });
      const restrictedCookie = extractCookieHeader(initialSignIn);
      const enableRes = await auth.api.enableTwoFactor({
        headers: new Headers({ cookie: restrictedCookie }),
        body: { password },
      });
      const totpURI =
        "totpURI" in enableRes && typeof enableRes.totpURI === "string"
          ? enableRes.totpURI
          : "";
      await auth.api.verifyTOTP({
        headers: new Headers({ cookie: restrictedCookie }),
        body: { code: generateTotp(totpURI) },
      });

      const loginStep1 = await auth.api.signInEmail({
        body: { email, password },
        asResponse: true,
      });
      const partialCookie = extractCookieHeader(loginStep1);
      const partialHeaders = new Headers({ cookie: partialCookie });

      // 5 wrong TOTP / backup code attempts
      for (let i = 0; i < 5; i++) {
        const fail = await verifyStaffTwoFactor(
          { mode: i % 2 === 0 ? "totp" : "backup", code: "000000" },
          {
            auth,
            db: ctx.appDb,
            headers: partialHeaders,
            clock: t0,
            secret: TEST_STAFF_SECRET,
          },
        );
        expect(isErr(fail)).toBe(true);
      }

      // 6th attempt with the VALID TOTP code is blocked within 15 min
      const blocked = await verifyStaffTwoFactor(
        { mode: "totp", code: generateTotp(totpURI) },
        {
          auth,
          db: ctx.appDb,
          headers: partialHeaders,
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(isErr(blocked)).toBe(true);
      if (isErr(blocked)) {
        expect(blocked.error.code).toBe("LOCKED_OUT");
      }
    });

    it("F1-04 AC-4 & AC-12: expired/revoked/reused invitations fail, and concurrent accepts create only 1 user", async () => {
      const t0 = createFixedClock("2026-12-01T10:00:00.000Z");
      const auth = createStaffAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
      });

      // Expired invitation (> 72h)
      const expInv = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email: "expired@example.test", role: "attendant", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      const after73h = createFixedClock("2026-12-04T11:00:00.000Z");
      const expAccept = await acceptStaffInvitation(
        {
          token: isOk(expInv) ? expInv.value.token : "",
          name: "Expirado",
          password: "StaffPassword!2026",
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: after73h,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(isErr(expAccept)).toBe(true);

      // Revoked invitation
      const revInv = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email: "revoked@example.test", role: "attendant", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      await revokeStaffInvitation(
        TEST_ADMIN_ACTOR,
        isOk(revInv) ? revInv.value.invitationId : "",
        { db: ctx.appDb, clock: t0 },
      );
      const revAccept = await acceptStaffInvitation(
        {
          token: isOk(revInv) ? revInv.value.token : "",
          name: "Revogado",
          password: "StaffPassword!2026",
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(isErr(revAccept)).toBe(true);

      // AC-12: Two concurrent accepts of the same invitation create exactly 1 user
      const raceInv = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email: "race@example.test", role: "attendant", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      const raceToken = isOk(raceInv) ? raceInv.value.token : "";

      const [r1, r2] = await Promise.all([
        acceptStaffInvitation(
          { token: raceToken, name: "Primeiro", password: "StaffPassword!2026" },
          {
            auth,
            db: ctx.appDb,
            headers: new Headers(),
            clock: t0,
            secret: TEST_STAFF_SECRET,
          },
        ),
        acceptStaffInvitation(
          { token: raceToken, name: "Segundo", password: "StaffPassword!2026" },
          {
            auth,
            db: ctx.appDb,
            headers: new Headers(),
            clock: t0,
            secret: TEST_STAFF_SECRET,
          },
        ),
      ]);

      const successes = [r1, r2].filter((r) => isOk(r));
      const failures = [r1, r2].filter((r) => isErr(r));
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);

      const createdUsers = await ctx.appDb
        .select()
        .from(staffUser)
        .where(eq(staffUser.email, "race@example.test"));
      expect(createdUsers).toHaveLength(1);
    });

    it("F1-04 AC-5 & AC-13: 5 wrong passwords lock out existing and non-existent emails identically", async () => {
      const t0 = createFixedClock("2026-12-01T14:00:00.000Z");
      const auth = createStaffAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
      });

      const email = "lockout@example.test";
      const missingEmail = "missing.staff@example.test";
      const rightPassword = "RightStaffPassword!2026";

      const inv = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email, role: "attendant", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      await acceptStaffInvitation(
        {
          token: isOk(inv) ? inv.value.token : "",
          name: "Atendente",
          password: rightPassword,
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );

      for (let i = 0; i < 5; i++) {
        const failExisting = await signInStaff(
          { email, password: "WrongPassword!9999" },
          {
            auth,
            db: ctx.appDb,
            headers: new Headers(),
            clock: t0,
            secret: TEST_STAFF_SECRET,
          },
        );
        const failMissing = await signInStaff(
          { email: missingEmail, password: "WrongPassword!9999" },
          {
            auth,
            db: ctx.appDb,
            headers: new Headers(),
            clock: t0,
            secret: TEST_STAFF_SECRET,
          },
        );
        expect(failExisting).toEqual(failMissing);
      }

      // 6th attempt locked out identically for both existing (even with right password!) and missing
      const lockedExisting = await signInStaff(
        { email, password: rightPassword },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      const lockedMissing = await signInStaff(
        { email: missingEmail, password: rightPassword },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(lockedExisting).toEqual(lockedMissing);
      expect(isErr(lockedExisting)).toBe(true);
      if (isErr(lockedExisting)) {
        expect(lockedExisting.error.code).toBe("LOCKED_OUT");
      }

      // Verify both counters reached 5 in rate_limit
      const rlRows = await ctx.appDb.select().from(rateLimit);
      expect(rlRows.filter((r) => r.count === 5)).toHaveLength(2);

      // After 15 minutes, right password succeeds again
      const after15Min = createFixedClock("2026-12-01T14:15:01.000Z");
      const unlocked = await signInStaff(
        { email, password: rightPassword },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: after15Min,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(isOk(unlocked)).toBe(true);
    });

    it("F1-04 AC-14: staff password reset does not authenticate, revokes old sessions, and next login still requires TOTP", async () => {
      const transport = new MemoryTransport();
      const t0 = createFixedClock("2026-12-01T11:00:00.000Z");
      const auth = createStaffAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
      });

      const email = "reset.staff@example.test";
      const oldPassword = "OldStaffPassword!2026";
      const newPassword = "NewStaffPassword!2026";

      const inv = await createStaffInvitation(
        TEST_ADMIN_ACTOR,
        { email, role: "admin", unitIds: [] },
        {
          db: ctx.appDb,
          clock: t0,
          skipEmail: true,
          secret: TEST_STAFF_SECRET,
          baseUrl: "http://127.0.0.1:3000",
        },
      );
      const accept = await acceptStaffInvitation(
        {
          token: isOk(inv) ? inv.value.token : "",
          name: "Staff Reset",
          password: oldPassword,
        },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      const staffId = isOk(accept) ? accept.value.userId : "";

      // Enroll 2FA
      const initSignIn = await auth.api.signInEmail({
        body: { email, password: oldPassword },
        asResponse: true,
      });
      const cookie = extractCookieHeader(initSignIn);
      const enable = await auth.api.enableTwoFactor({
        headers: new Headers({ cookie }),
        body: { password: oldPassword },
      });
      const totpURI =
        "totpURI" in enable && typeof enable.totpURI === "string"
          ? enable.totpURI
          : "";
      await auth.api.verifyTOTP({
        headers: new Headers({ cookie }),
        body: { code: generateTotp(totpURI) },
      });

      // Request & perform password reset
      const reqRes = await requestStaffPasswordReset(
        { email },
        { auth, db: ctx.appDb },
      );
      expect(isOk(reqRes)).toBe(true);
      await waitForEmailCount(transport, 1);

      const resetToken = extractTokenFromText(transport.sent[0]!.text);
      const resetRes = await resetStaffPassword(
        { token: resetToken, newPassword },
        { auth, db: ctx.appDb },
      );
      expect(isOk(resetRes)).toBe(true);

      // No active session exists after reset (old sessions revoked, no auto-login)
      const sessionsAfter = await ctx.appDb
        .select()
        .from(staffSession)
        .where(eq(staffSession.userId, staffId));
      expect(sessionsAfter).toHaveLength(0);

      // Next login with new password still requires 2FA (step: "verify_2fa")
      const nextLogin = await signInStaff(
        { email, password: newPassword },
        {
          auth,
          db: ctx.appDb,
          headers: new Headers(),
          clock: t0,
          secret: TEST_STAFF_SECRET,
        },
      );
      expect(isOk(nextLogin)).toBe(true);
      if (isOk(nextLogin)) {
        expect(nextLogin.value.step).toBe("verify_2fa");
      }
    });

    it("F1-04 AC-7 & AC-9 and F1-05 AC-4, AC-6 & IDOR: public sign-up 404, create-admin guard, wrapper error normalization, sensitive audit with unit_id, and IDOR harness", async () => {
      const t0 = createFixedClock("2026-12-01T16:00:00.000Z");
      const km60 = await getSeededUnit(ctx, "km60");
      const morrotes = await getSeededUnit(ctx, "morrotes");

      const auth = createStaffAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
      });

      const signUpHttp = await handleStaffAuthRequest(
        new Request("http://127.0.0.1:3000/api/auth/staff/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Publico",
            email: "publico@example.test",
            password: "StaffPassword!2026",
          }),
        }),
        { auth },
      );
      expect(signUpHttp.status).toBe(404);

      // AC-9: create-admin bootstrap
      const firstAdmin = await createAdminInvitation({
        email: "admin1@example.test",
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
      });
      await acceptStaffInvitation(
        {
          token: firstAdmin.token,
          name: "Primeiro Admin",
          password: "AdminPassword!2026",
        },
        { auth, db: ctx.appDb, headers: new Headers(), secret: TEST_STAFF_SECRET },
      );

      await expect(
        createAdminInvitation({
          email: "admin2@example.test",
          db: ctx.appDb,
          baseUrl: "http://127.0.0.1:3000",
          secret: TEST_STAFF_SECRET,
        }),
      ).rejects.toThrow(/--force/);

      const forcedAdmin = await createAdminInvitation({
        email: "admin2@example.test",
        force: true,
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_STAFF_SECRET,
      });
      expect(forcedAdmin.inviteUrl).toContain("/admin/convite/");

      // Enroll 2FA for firstAdmin to test withStaffAction AC-4 & AC-6
      const initSignIn = await auth.api.signInEmail({
        body: { email: "admin1@example.test", password: "AdminPassword!2026" },
        asResponse: true,
      });
      const cookie = extractCookieHeader(initSignIn);
      const enable = await auth.api.enableTwoFactor({
        headers: new Headers({ cookie }),
        body: { password: "AdminPassword!2026" },
      });
      const totpURI =
        "totpURI" in enable && typeof enable.totpURI === "string"
          ? enable.totpURI
          : "";
      const confirmRes = await auth.api.verifyTOTP({
        headers: new Headers({ cookie }),
        body: { code: generateTotp(totpURI) },
        asResponse: true,
      });
      const adminCookie = extractCookieHeader(confirmRes) || cookie;

      // F1-05 AC-4: Thrown error inside handler becomes generic INTERNAL_ERROR without stack/message leak
      const throwingAction = withStaffAction(
        "stock.edit",
        z.object({ unitId: z.uuid() }),
        async () => {
          throw new Error("SENSITIVE_DB_INTERNAL_DETAIL_12345");
        },
        {
          getUnitId: (i) => i.unitId,
          deps: {
            auth,
            db: ctx.appDb,
            headers: new Headers({ cookie: adminCookie }),
            clock: t0,
          },
        },
      );
      const thrownResult = await throwingAction({ unitId: km60.id });
      expect(isErr(thrownResult)).toBe(true);
      if (isErr(thrownResult)) {
        expect(thrownResult.error.code).toBe("INTERNAL_ERROR");
        expect(thrownResult.error.message).not.toContain(
          "SENSITIVE_DB_INTERNAL_DETAIL_12345",
        );
      }

      // F1-05 AC-6: Sensitive action records audit_log with unit_id
      const sensitiveAction = withStaffAction(
        "stock.edit",
        z.object({ unitId: z.uuid() }),
        async ({ input }) => ok({ unitId: input.unitId }),
        {
          getUnitId: (i) => i.unitId,
          entityType: "stock_level",
          deps: {
            auth,
            db: ctx.appDb,
            headers: new Headers({ cookie: adminCookie }),
            clock: t0,
          },
        },
      );
      const okRes = await sensitiveAction({ unitId: morrotes.id });
      expect(isOk(okRes)).toBe(true);

      const audits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, "stock.edit"));
      expect(audits).toHaveLength(1);
      expect(audits[0]?.unitId).toBe(morrotes.id);

      // F1-05 IDOR harness: non-admin actors cannot call createStaffInvitation
      await expectForbidden(
        (actor) =>
          createStaffInvitation(
            actor,
            { email: "idor@example.test", role: "attendant", unitIds: [] },
            { db: ctx.appDb, skipEmail: true, secret: TEST_STAFF_SECRET },
          ),
        [
          ANON_ACTOR,
          {
            realm: "customer",
            id: "cust-1",
            name: "Cliente",
            email: "c@example.test",
            emailVerified: true,
          },
          {
            realm: "staff",
            id: "mgr-1",
            name: "Gerente",
            email: "m@example.test",
            role: "manager",
            unitIds: [km60.id],
            isAdmin: false,
          },
          {
            realm: "staff_pending_2fa",
            id: "admin-pending",
            name: "Pending",
            email: "p@example.test",
            role: "admin",
          },
        ],
      );
    });
  },
);
