import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eraseCustomerAccount } from "@/app/_composition/privacy";
import { auditLog } from "@/lib/db/schema";
import { isErr, isOk } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import {
  createCustomerAddress,
  deleteCustomerAddress,
  signInCustomer,
  signUpCustomer,
  updateCustomerAddress,
  verifyCustomerEmail,
} from "@/modules/identity/commands";
import { createCustomerAuth } from "@/modules/identity/customer-auth";
import type { CustomerActor } from "@/modules/identity/dto";
import { listCustomerAddresses } from "@/modules/identity/queries";
import {
  customerAccount,
  customerAddress,
  customerSession,
  customerUser,
} from "@/modules/identity/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import { submitPrivacyRequest } from "@/modules/privacy/commands";
import { getSetting } from "@/modules/settings/queries";
import {
  listCustomerConsents,
  listCustomerPrivacyRequests,
} from "@/modules/privacy/queries";
import { consent, privacyRequest } from "@/modules/privacy/schema";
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
  if (!match?.[1]) throw new Error("Missing token in email text");
  return decodeURIComponent(match[1]);
}

describe.skipIf(!hasDatabase)(
  "F1-08: customer account, addresses, consents, and LGPD erasure (real Postgres)",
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

    it("F1-08 AC-1: rejects signup without terms acceptance; records versioned append-only consent when accepted", async () => {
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

      const rejected = await signUpCustomer(
        {
          name: "Sem Termos",
          email: "noterms@example.test",
          password: "CustomerPassword!2026",
          acceptTerms: false,
        },
        { auth, db: ctx.appDb },
      );
      expect(isErr(rejected)).toBe(true);

      const accepted = await signUpCustomer(
        {
          name: "Com Termos",
          email: "terms@example.test",
          password: "CustomerPassword!2026",
          acceptTerms: true,
          marketingEmail: false,
        },
        { auth, db: ctx.appDb },
      );
      expect(isOk(accepted)).toBe(true);

      const [user] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.email, "terms@example.test"));
      const [expectedTerms, expectedPrivacy] = await Promise.all([
        getSetting("legal.termsVersion", { fresh: true, db: ctx.appDb }),
        getSetting("legal.privacyVersion", { fresh: true, db: ctx.appDb }),
      ]);
      expect(user?.termsVersion).toBe(expectedTerms);
      expect(user?.privacyVersion).toBe(expectedPrivacy);
      expect(user?.acceptedAt).not.toBeNull();

      const consentRows = await ctx.appDb.select().from(consent);
      expect(consentRows.map((c) => c.purpose).sort()).toEqual([
        "marketing_email",
        "privacy",
        "terms",
      ]);

      // Append-only enforcement on `consent`
      await expect(
        ctx.appDb
          .update(consent)
          .set({ granted: false })
          .where(eq(consent.id, consentRows[0]!.id)),
      ).rejects.toThrow();
      await expect(
        ctx.appDb.delete(consent).where(eq(consent.id, consentRows[0]!.id)),
      ).rejects.toThrow();
    });

    it("F1-08 AC-2, AC-3 & AC-6: address IDOR, single default address constraint, and zero PII in audit_log", async () => {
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

      await signUpCustomer(
        {
          name: "Cliente A",
          email: "clientea@example.test",
          password: "CustomerPassword!2026",
          acceptTerms: true,
        },
        { auth, db: ctx.appDb },
      );
      await signUpCustomer(
        {
          name: "Cliente B",
          email: "clienteb@example.test",
          password: "CustomerPassword!2026",
          acceptTerms: true,
        },
        { auth, db: ctx.appDb },
      );

      const [userA] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.email, "clientea@example.test"));
      const [userB] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.email, "clienteb@example.test"));

      const actorA: CustomerActor = {
        realm: "customer",
        id: userA!.id,
        name: userA!.name,
        email: userA!.email,
        emailVerified: true,
      };
      const actorB: CustomerActor = {
        realm: "customer",
        id: userB!.id,
        name: userB!.name,
        email: userB!.email,
        emailVerified: true,
      };

      const addr1 = await createCustomerAddress(
        actorA,
        {
          label: "Casa",
          cep: "88701-000",
          street: "Rua Marcolino Martins Cabral",
          number: "100",
          neighborhood: "Centro",
          city: "Tubarão",
          isDefault: true,
        },
        { db: ctx.appDb },
      );
      expect(isOk(addr1)).toBe(true);

      const addr2 = await createCustomerAddress(
        actorA,
        {
          label: "Trabalho",
          cep: "88704-000",
          street: "Av. Patrício Lima",
          number: "200",
          neighborhood: "Humaitá",
          city: "Tubarão",
          isDefault: true,
        },
        { db: ctx.appDb },
      );
      expect(isOk(addr2)).toBe(true);

      // AC-3: Only 1 default address for customer A
      const allA = await ctx.appDb
        .select()
        .from(customerAddress)
        .where(eq(customerAddress.customerId, actorA.id));
      expect(allA.filter((a) => a.isDefault)).toHaveLength(1);

      // AC-2: Customer B cannot list, update, or delete Customer A's address
      expect(
        isErr(await listCustomerAddresses(actorB, actorA.id, { db: ctx.appDb })),
      ).toBe(true);
      expect(
        isErr(
          await updateCustomerAddress(
            actorB,
            {
              addressId: isOk(addr1) ? addr1.value.id : "",
              label: "Hack",
              cep: "88701-000",
              street: "Rua X",
              number: "1",
              neighborhood: "Centro",
              city: "Tubarão",
              isDefault: false,
            },
            { db: ctx.appDb },
          ),
        ),
      ).toBe(true);
      expect(
        isErr(
          await deleteCustomerAddress(
            actorB,
            { addressId: isOk(addr1) ? addr1.value.id : "" },
            { db: ctx.appDb },
          ),
        ),
      ).toBe(true);

      // AC-6: No street, CEP, or email in audit_log
      const audits = await ctx.appDb.select().from(auditLog);
      const serialized = JSON.stringify(audits);
      expect(serialized).not.toContain("Marcolino");
      expect(serialized).not.toContain("88701");
      expect(serialized).not.toContain("clientea@example.test");
    });

    it("F1-08 AC-4 & AC-5: export request isolation and complete account erasure with email reuse", async () => {
      const transport = new MemoryTransport();
      const t0 = createFixedClock("2026-12-03T12:00:00.000Z");
      const auth = createCustomerAuth({
        db: ctx.appDb,
        baseUrl: "http://127.0.0.1:3000",
        secret: TEST_SECRET,
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: transport,
        emailFrom: TEST_FROM,
      });

      const email = "erasure.customer@example.test";
      const password = "CustomerPassword!2026";

      await signUpCustomer(
        { name: "Cliente Excluir", email, password, acceptTerms: true },
        { auth, db: ctx.appDb, clock: t0 },
      );
      await waitForEmailCount(transport, 1);
      await verifyCustomerEmail(
        { token: extractTokenFromText(transport.sent[0]!.text) },
        { auth, db: ctx.appDb },
      );
      await signInCustomer(
        { email, password },
        { auth, db: ctx.appDb, headers: new Headers() },
      );

      const [user] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.email, email));
      const actor: CustomerActor = {
        realm: "customer",
        id: user!.id,
        name: user!.name,
        email: user!.email,
        emailVerified: true,
      };

      // AC-5: Export request visible to owner, denied to another customer
      const exportReq = await submitPrivacyRequest(
        actor,
        { type: "export" },
        { db: ctx.appDb },
      );
      expect(isOk(exportReq)).toBe(true);

      const myReqs = await listCustomerPrivacyRequests(actor, actor.id, {
        db: ctx.appDb,
      });
      expect(isOk(myReqs)).toBe(true);
      if (isOk(myReqs)) {
        expect(myReqs.value).toHaveLength(1);
        expect(myReqs.value[0]?.status).toBe("open");
      }

      const otherCustomer: CustomerActor = {
        realm: "customer",
        id: "other-cust-id",
        name: "Outro",
        email: "other@example.test",
        emailVerified: true,
      };
      expect(
        isErr(
          await listCustomerPrivacyRequests(otherCustomer, actor.id, {
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);
      expect(
        isErr(
          await listCustomerConsents(otherCustomer, actor.id, {
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);

      // AC-4: Self-service erasure anonymizes user, deletes accounts/sessions/addresses, pseudonymizes privacy_request
      const erased = await eraseCustomerAccount(
        actor,
        { currentPassword: password, confirmation: "EXCLUIR" },
        { db: ctx.appDb, clock: t0, secret: TEST_SECRET },
      );
      expect(isOk(erased)).toBe(true);

      const [afterUser] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.id, actor.id));
      expect(afterUser?.name).toBe("Cliente removido");
      expect(afterUser?.email).toBe(`deleted+${actor.id}@invalid`);
      expect(afterUser?.phone).toBeNull();
      expect(afterUser?.anonymizedAt).not.toBeNull();

      expect(
        await ctx.appDb
          .select()
          .from(customerAccount)
          .where(eq(customerAccount.userId, actor.id)),
      ).toHaveLength(0);
      expect(
        await ctx.appDb
          .select()
          .from(customerSession)
          .where(eq(customerSession.userId, actor.id)),
      ).toHaveLength(0);

      const doneReqs = await ctx.appDb
        .select()
        .from(privacyRequest)
        .where(eq(privacyRequest.type, "erasure"));
      expect(doneReqs).toHaveLength(1);
      expect(doneReqs[0]?.status).toBe("done");
      expect(doneReqs[0]?.contactEmail).toMatch(/^hmac:[0-9a-f]{32}$/);
      expect(doneReqs[0]?.contactEmail).not.toContain(email);

      // Old login fails, and the email can be reused in a fresh signup
      expect(
        isErr(
          await signInCustomer(
            { email, password },
            { auth, db: ctx.appDb, headers: new Headers() },
          ),
        ),
      ).toBe(true);

      const reuse = await signUpCustomer(
        { name: "Novo Cadastro", email, password, acceptTerms: true },
        { auth, db: ctx.appDb, clock: t0 },
      );
      expect(isOk(reuse)).toBe(true);
    });
  },
);
