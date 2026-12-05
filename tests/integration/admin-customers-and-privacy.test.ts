import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireOrderEmailHandler } from "@/app/_composition/jobs";
import {
  eraseCustomerAccount,
  processAdminPrivacyErasure,
  processAdminPrivacyExport,
} from "@/app/_composition/privacy";
import { auditLog } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import { createFixedClock } from "@/lib/time";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import { productImage } from "@/modules/catalog/schema";
import {
  createCustomerAddress,
  signUpCustomer,
  verifyCustomerEmail,
} from "@/modules/identity/commands";
import { createCustomerAuth } from "@/modules/identity/customer-auth";
import type { CustomerActor, StaffActor } from "@/modules/identity/dto";
import {
  customerIdentityExporter,
  findCustomerIdByEmail,
} from "@/modules/identity/queries";
import {
  customerAccount,
  customerAddress,
  customerSession,
  customerUser,
} from "@/modules/identity/schema";
import { applyStock } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import {
  completeOrder,
  confirmOrder,
  createOrder,
  eraseOrderSubjectData,
  markReady,
  mintAccessToken,
  recordStorePayment,
  startPreparing,
} from "@/modules/orders/commands";
import {
  ANONYMIZED_CONTACT_EMAIL,
  ANONYMIZED_CONTACT_NAME,
} from "@/modules/orders/dto";
import {
  getAdminCustomerDetail,
  listAdminCustomers,
} from "@/modules/orders/queries";
import { order, orderAccessToken, orderItem } from "@/modules/orders/schema";
import {
  confirmPublicPrivacyRequest,
  rejectAdminPrivacyRequest,
  submitPrivacyRequest,
  submitPublicPrivacyRequest,
} from "@/modules/privacy/commands";
import { privacyExportPayloadSchema } from "@/modules/privacy/dto";
import { listAdminPrivacyRequests } from "@/modules/privacy/queries";
import { consent, privacyRequest } from "@/modules/privacy/schema";
import { setSetting } from "@/modules/settings/commands";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_SECRET = "test_customer_auth_secret_minimum_32_characters_long_02";
const TEST_FROM = "Santa Luzia <nao-responda@example.test>";

function makeStaff(
  role: "attendant" | "pharmacist" | "manager" | "admin",
  unitIds: string[] = [],
  id = `staff-${role}-${randomUUID().slice(0, 6)}`,
): StaffActor {
  return {
    realm: "staff",
    id,
    name: `Staff ${role}`,
    email: `${id}@example.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

function extractCustomerVerifyToken(text: string): string {
  const match = text.match(/[?&]token=([^\s&"']+)/);
  if (!match?.[1]) throw new Error("Missing customer verify token in email");
  return decodeURIComponent(match[1]);
}

function extractPrivacyConfirmToken(text: string): string {
  const match = text.match(
    /\/privacidade\/solicitacao\/confirmar\/([A-Za-z0-9_-]{43})/,
  );
  if (!match?.[1]) throw new Error("Missing privacy confirm token in email");
  return match[1];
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

describe.skipIf(!hasDatabase)(
  "F3a-07: Admin customers, public LGPD requests, export, erasure, and RBAC (real Postgres)",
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

    async function seedTwoUnitsAndProduct(admin: StaffActor) {
      const unitA = await makeUnitWithProfile(ctx, {
        slug: `unit-a-${randomUUID().slice(0, 6)}`,
        name: "Unidade A",
        shortName: "Unidade A",
      });
      const unitB = await makeUnitWithProfile(ctx, {
        slug: `unit-b-${randomUUID().slice(0, 6)}`,
        name: "Unidade B",
        shortName: "Unidade B",
      });

      const catRes = await createCategory(
        admin,
        {
          name: `Higiene Pessoal ${randomUUID().slice(0, 6)}`,
          sellable: true,
          requiresReview: false,
          published: true,
          sort: 1,
        },
        { db: ctx.appDb },
      );
      if (isErr(catRes)) throw new Error(catRes.error.message);

      const prodRes = await createProduct(
        admin,
        {
          name: `Sabonete Liquido Suave 250ml ${randomUUID().slice(0, 6)}`,
          description:
            "Sabonete liquido dermatologicamente testado para uso diario em pele sensivel.",
          categoryId: catRes.value.id,
          maxPerCart: 10,
          ean: "7891000100103",
        },
        { db: ctx.appDb },
      );
      if (isErr(prodRes)) throw new Error(prodRes.error.message);

      const priceRes = await updateProductPrice(
        admin,
        { productId: prodRes.value.id, priceCents: 2490 },
        { db: ctx.appDb },
      );
      if (isErr(priceRes)) throw new Error(priceRes.error.message);

      const storageHash = randomBytes(32).toString("hex");
      await ctx.appDb.insert(productImage).values({
        productId: prodRes.value.id,
        storageKey: `${storageHash.slice(0, 2)}/${storageHash}`,
        width: 640,
        height: 640,
        alt: "Sabonete",
        sort: 0,
        isPrimary: true,
      });

      const pubRes = await publishProduct(
        admin,
        { productId: prodRes.value.id },
        { db: ctx.appDb },
      );
      if (isErr(pubRes)) throw new Error(pubRes.error.message);

      await ctx.migratorPool.query(
        `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version", "updated_by")
         VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', 'true'::jsonb, 1, 'test-seed')
         ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = 'true'::jsonb`,
      );

      for (const u of [unitA, unitB]) {
        const stockRes = await applyStock(ctx.appDb, {
          unitId: u.id,
          productId: prodRes.value.id,
          delta: 20,
          reason: "MANUAL_EDIT",
          actorId: admin.id,
          note: "Initial test stock",
        });
        if (isErr(stockRes)) throw new Error(stockRes.error.message);

        await setSetting(admin, "checkout.enabled", true, {
          unitId: u.id,
          db: ctx.appDb,
          checkoutReadinessProbes: {
            hasUnitStockReview: async () => true,
          },
        });
      }

      return { unitA, unitB, productId: prodRes.value.id };
    }

    async function createCustomerWithAccount(input: {
      name: string;
      email: string;
      password: string;
      clock: ReturnType<typeof createFixedClock>;
    }) {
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

      const signed = await signUpCustomer(
        {
          name: input.name,
          email: input.email,
          password: input.password,
          acceptTerms: true,
          marketingEmail: false,
        },
        { auth, db: ctx.appDb, clock: input.clock },
      );
      expect(isOk(signed)).toBe(true);
      await waitForEmailCount(transport, 1);

      const verified = await verifyCustomerEmail(
        { token: extractCustomerVerifyToken(transport.sent[0]!.text) },
        { auth, db: ctx.appDb },
      );
      expect(isOk(verified)).toBe(true);

      const [user] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.email, input.email.toLowerCase()));
      expect(user).toBeDefined();

      const actor: CustomerActor = {
        realm: "customer",
        id: user!.id,
        name: user!.name,
        email: user!.email,
        emailVerified: true,
      };
      return { actor, auth };
    }

    async function placeAndCompleteOrder(params: {
      unitId: string;
      productId: string;
      admin: StaffActor;
      actor: CustomerActor | { realm: "anon" };
      contactName: string;
      contactEmail: string;
      contactPhone: string;
      customerNote?: string;
      complete?: boolean;
      clock: ReturnType<typeof createFixedClock>;
    }) {
      const created = await createOrder(
        params.actor,
        {
          unitId: params.unitId,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: params.contactName,
            email: params.contactEmail,
            phone: params.contactPhone,
          },
          note: params.customerNote ?? "Retirar no balcao",
          idempotencyKey: `idem-${randomUUID()}`,
          items: [{ productId: params.productId, quantity: 2 }],
        },
        { db: ctx.appDb, clock: params.clock },
      );
      if (isErr(created)) throw new Error(created.error.message);

      if (params.complete) {
        const c1 = await confirmOrder(params.admin, created.value.id, {
          db: ctx.appDb,
          clock: params.clock,
        });
        if (isErr(c1)) throw new Error(c1.error.message);
        const c2 = await startPreparing(params.admin, created.value.id, {
          db: ctx.appDb,
          clock: params.clock,
        });
        if (isErr(c2)) throw new Error(c2.error.message);
        const c3 = await markReady(params.admin, created.value.id, {
          db: ctx.appDb,
          clock: params.clock,
        });
        if (isErr(c3)) throw new Error(c3.error.message);
        const c4 = await recordStorePayment(
          params.admin,
          {
            orderId: created.value.id,
            method: "pix",
            amountCents: created.value.totalCents,
          },
          { db: ctx.appDb, clock: params.clock },
        );
        if (isErr(c4)) throw new Error(c4.error.message);
        const c5 = await completeOrder(params.admin, created.value.id, {
          db: ctx.appDb,
          clock: params.clock,
        });
        if (isErr(c5)) throw new Error(c5.error.message);
      }

      return created.value;
    }

    it("F3a-07 AC-1: manager of unit A cannot see contacts only in unit B (IDOR); admin sees all", async () => {
      const clock = createFixedClock("2026-12-04T12:00:00.000Z");
      const admin = makeStaff("admin");
      const { unitA, unitB, productId } = await seedTwoUnitsAndProduct(admin);
      const managerA = makeStaff("manager", [unitA.id]);

      const orderOnlyA = await placeAndCompleteOrder({
        unitId: unitA.id,
        productId,
        admin,
        actor: { realm: "anon" },
        contactName: "Alice Unidade A",
        contactEmail: "alice.a@example.test",
        contactPhone: "(48) 99999-1111",
        clock,
      });

      const orderOnlyB = await placeAndCompleteOrder({
        unitId: unitB.id,
        productId,
        admin,
        actor: { realm: "anon" },
        contactName: "Bruno Unidade B",
        contactEmail: "bruno.b@example.test",
        contactPhone: "(48) 99999-2222",
        clock,
      });

      // Manager A list sees only Alice (unit A), never Bruno (unit B)
      const listA = await listAdminCustomers(managerA, {}, { db: ctx.appDb });
      expect(isOk(listA)).toBe(true);
      if (isOk(listA)) {
        expect(listA.value.items.map((i) => i.contactEmail)).toEqual([
          "alice.a@example.test",
        ]);
      }

      // Manager A explicitly filtering by unit B is FORBIDDEN
      const listBForbidden = await listAdminCustomers(
        managerA,
        { unitId: unitB.id },
        { db: ctx.appDb },
      );
      expect(isErr(listBForbidden)).toBe(true);

      // Manager A accessing detail of unit B contact gets NOT_FOUND (404 IDOR)
      const detailB = await getAdminCustomerDetail(managerA, orderOnlyB.id, {
        db: ctx.appDb,
      });
      expect(isErr(detailB)).toBe(true);
      if (isErr(detailB)) {
        expect(detailB.error.code).toBe("NOT_FOUND");
      }

      // Manager A accessing detail of unit A contact succeeds
      const detailA = await getAdminCustomerDetail(managerA, orderOnlyA.id, {
        db: ctx.appDb,
      });
      expect(isOk(detailA)).toBe(true);

      // Admin sees both Alice and Bruno
      const listAdmin = await listAdminCustomers(admin, {}, { db: ctx.appDb });
      expect(isOk(listAdmin)).toBe(true);
      if (isOk(listAdmin)) {
        expect(listAdmin.value.items.map((i) => i.contactEmail).sort()).toEqual([
          "alice.a@example.test",
          "bruno.b@example.test",
        ]);
      }

      // Search by normalized phone works
      const searchPhone = await listAdminCustomers(
        admin,
        { query: "48999992222" },
        { db: ctx.appDb },
      );
      expect(isOk(searchPhone)).toBe(true);
      if (isOk(searchPhone)) {
        expect(searchPhone.value.items).toHaveLength(1);
        expect(searchPhone.value.items[0]?.contactEmail).toBe(
          "bruno.b@example.test",
        );
      }
    });

    it("F3a-07 AC-2 & AC-6: public request requires single-use email confirmation, reuse/expiry fails, zero PII in job/audit/logs", async () => {
      const clock = createFixedClock("2026-12-04T12:00:00.000Z");
      const transport = new MemoryTransport();
      const logLines: string[] = [];
      const captureLogger = createLogger({
        level: "debug",
        destination: new Writable({
          write(chunk, _enc, cb) {
            logLines.push(chunk.toString("utf8"));
            cb();
          },
        }),
      });

      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: {
          transport,
          from: TEST_FROM,
          baseUrl: "http://127.0.0.1:3000",
          logger: captureLogger,
        },
      });

      const guestEmail = "titular.sem.conta@example.test";
      const submitted = await submitPublicPrivacyRequest(
        { email: guestEmail, type: "export" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(submitted)).toBe(true);
      if (!isOk(submitted)) return;

      // Remains pending_verification before confirmation
      const [beforeConfirm] = await ctx.appDb
        .select()
        .from(privacyRequest)
        .where(eq(privacyRequest.id, submitted.value.requestId));
      expect(beforeConfirm?.status).toBe("pending_verification");
      expect(beforeConfirm?.verifyTokenHash).toBeNull();

      // Job payload has zero PII and zero token
      const jobs = await ctx.appDb.select().from(job);
      expect(jobs).toHaveLength(1);
      expect(JSON.stringify(jobs)).not.toContain(guestEmail);

      // Process email job -> mints token at send time
      const processed = await queue.runOnce({ db: ctx.appDb, clock });
      expect(processed.succeeded).toBe(1);
      expect(transport.sent).toHaveLength(1);

      const rawToken = extractPrivacyConfirmToken(transport.sent[0]!.text);

      // DB stores only hash, never raw token
      const [afterEmail] = await ctx.appDb
        .select()
        .from(privacyRequest)
        .where(eq(privacyRequest.id, submitted.value.requestId));
      expect(afterEmail?.verifyTokenHash).toBeTruthy();
      expect(afterEmail?.verifyTokenHash).not.toBe(rawToken);
      expect(afterEmail?.verifyTokenHash).toMatch(/^[0-9a-f]{64}$/);

      // Malformed token fails
      expect(
        isErr(
          await confirmPublicPrivacyRequest(
            { token: "not-a-valid-token" },
            { db: ctx.appDb, clock },
          ),
        ),
      ).toBe(true);

      // Valid token transitions pending_verification -> open
      const confirmed = await confirmPublicPrivacyRequest(
        { token: rawToken },
        { db: ctx.appDb, clock },
      );
      expect(isOk(confirmed)).toBe(true);

      const [afterConfirm] = await ctx.appDb
        .select()
        .from(privacyRequest)
        .where(eq(privacyRequest.id, submitted.value.requestId));
      expect(afterConfirm?.status).toBe("open");
      expect(afterConfirm?.verifiedAt).not.toBeNull();
      expect(afterConfirm?.verifyTokenHash).toBeNull();

      // Reusing the same token fails (single-use)
      const reuse = await confirmPublicPrivacyRequest(
        { token: rawToken },
        { db: ctx.appDb, clock },
      );
      expect(isErr(reuse)).toBe(true);

      // Expired (>24h) token fails
      const submitted2 = await submitPublicPrivacyRequest(
        { email: "expirado@example.test", type: "erasure" },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(submitted2)).toBe(true);
      await queue.runOnce({ db: ctx.appDb, clock });
      const expiredToken = extractPrivacyConfirmToken(transport.sent[1]!.text);
      const clockExpired = createFixedClock("2026-12-05T13:00:00.000Z"); // +25h
      const expiredRes = await confirmPublicPrivacyRequest(
        { token: expiredToken },
        { db: ctx.appDb, clock: clockExpired },
      );
      expect(isErr(expiredRes)).toBe(true);

      // AC-6: Zero PII or raw tokens in audit_log, jobs, or pino logs
      const audits = await ctx.appDb.select().from(auditLog);
      const serializedAudits = JSON.stringify(audits);
      const serializedJobs = JSON.stringify(await ctx.appDb.select().from(job));
      const serializedLogs = logLines.join("\n");

      for (const secret of [guestEmail, "expirado@example.test", rawToken, expiredToken]) {
        expect(serializedAudits).not.toContain(secret);
        expect(serializedJobs).not.toContain(secret);
        expect(serializedLogs).not.toContain(secret);
      }
    });

    it("F3a-07 AC-3 & modules/identity exporter/lookup: export contains ONLY subject data, validates schema, single download, and sends attachment-free done email", async () => {
      const clock = createFixedClock("2026-12-04T12:00:00.000Z");
      const admin = makeStaff("admin");
      const manager = makeStaff("manager", []);
      const attendant = makeStaff("attendant", []);
      const { unitA, productId } = await seedTwoUnitsAndProduct(admin);

      const custA = await createCustomerWithAccount({
        name: "Titular Alfa",
        email: "alfa@example.test",
        password: "PasswordAlfa!2026",
        clock,
      });
      const custB = await createCustomerWithAccount({
        name: "Titular Beta",
        email: "beta@example.test",
        password: "PasswordBeta!2026",
        clock,
      });

      await createCustomerAddress(
        custA.actor,
        {
          label: "Casa Alfa",
          cep: "88701-000",
          street: "Rua Exclusiva Alfa",
          number: "10",
          neighborhood: "Centro",
          city: "Tubarão",
          isDefault: true,
        },
        { db: ctx.appDb },
      );
      await createCustomerAddress(
        custB.actor,
        {
          label: "Casa Beta",
          cep: "88704-000",
          street: "Rua Secreta Beta",
          number: "20",
          neighborhood: "Humaitá",
          city: "Tubarão",
          isDefault: true,
        },
        { db: ctx.appDb },
      );

      await placeAndCompleteOrder({
        unitId: unitA.id,
        productId,
        admin,
        actor: custA.actor,
        contactName: "Titular Alfa",
        contactEmail: "alfa@example.test",
        contactPhone: "48999990001",
        complete: true,
        clock,
      });
      await placeAndCompleteOrder({
        unitId: unitA.id,
        productId,
        admin,
        actor: custB.actor,
        contactName: "Titular Beta",
        contactEmail: "beta@example.test",
        contactPhone: "48999990002",
        complete: true,
        clock,
      });

      // modules/identity tests: customerIdentityExporter returns only subject A and zero sensitive fields
      const idExportA = await customerIdentityExporter.exportCustomerData(
        ctx.appDb,
        custA.actor.id,
      );
      const idExportSerialized = JSON.stringify(idExportA);
      expect(idExportSerialized).toContain("alfa@example.test");
      expect(idExportSerialized).toContain("Rua Exclusiva Alfa");
      expect(idExportSerialized).not.toContain("beta@example.test");
      expect(idExportSerialized).not.toContain("Rua Secreta Beta");
      expect(idExportSerialized).not.toContain("password");
      expect(idExportSerialized).not.toContain("userAgent");
      expect(idExportSerialized).not.toContain("token");

      // modules/identity tests: findCustomerIdByEmail RBAC & nonexistent
      const lookupAdmin = await findCustomerIdByEmail(
        admin,
        "  ALFA@EXAMPLE.TEST ",
        { db: ctx.appDb },
      );
      expect(isOk(lookupAdmin) && lookupAdmin.value).toBe(custA.actor.id);

      const lookupMissing = await findCustomerIdByEmail(
        admin,
        "naoexiste@example.test",
        { db: ctx.appDb },
      );
      expect(isOk(lookupMissing) && lookupMissing.value).toBeNull();

      expect(
        isErr(
          await findCustomerIdByEmail(manager, "alfa@example.test", {
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);
      expect(
        isErr(
          await findCustomerIdByEmail(attendant, "alfa@example.test", {
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);

      // Customer A submits export request
      const reqRes = await submitPrivacyRequest(
        custA.actor,
        { type: "export" },
        { db: ctx.appDb },
      );
      expect(isOk(reqRes)).toBe(true);
      if (!isOk(reqRes)) return;

      const transport = new MemoryTransport();
      const queue = createJobQueue({ db: ctx.appDb, clock });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        clock,
        sendEmailDeps: {
          transport,
          from: TEST_FROM,
          baseUrl: "http://127.0.0.1:3000",
        },
      });

      const exported = await processAdminPrivacyExport(
        admin,
        {
          requestId: reqRes.value.id,
          verificationMethod: "conta autenticada verificada",
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isOk(exported)).toBe(true);
      if (!isOk(exported)) return;

      // Schema validation + strict isolation from Customer B
      const parsed = privacyExportPayloadSchema.safeParse(
        exported.value.payload,
      );
      expect(parsed.success).toBe(true);
      const serialized = JSON.stringify(exported.value.payload);
      expect(serialized).toContain("alfa@example.test");
      expect(serialized).toContain("Rua Exclusiva Alfa");
      expect(exported.value.payload.orders).toHaveLength(1);
      expect(exported.value.payload.orders[0]?.items).toHaveLength(1);
      expect(exported.value.payload.consents.length).toBeGreaterThanOrEqual(2);
      expect(serialized).not.toContain("beta@example.test");
      expect(serialized).not.toContain("Rua Secreta Beta");

      // Single download: second export on same request is rejected
      const secondExport = await processAdminPrivacyExport(
        admin,
        {
          requestId: reqRes.value.id,
          verificationMethod: "segunda tentativa",
        },
        { db: ctx.appDb, clock, jobQueue: queue },
      );
      expect(isErr(secondExport)).toBe(true);

      // privacy.request_done email sent without subject data/PII
      await queue.runOnce({ db: ctx.appDb, clock });
      expect(transport.sent).toHaveLength(1);
      expect(transport.sent[0]?.to).toBe("alfa@example.test");
      expect(transport.sent[0]?.text).not.toContain("Rua Exclusiva Alfa");
      expect(transport.sent[0]?.text).not.toContain("Titular Alfa");

      // AC-6: notes stored without PII, audit_log without PII
      const [reqRow] = await ctx.appDb
        .select()
        .from(privacyRequest)
        .where(eq(privacyRequest.id, reqRes.value.id));
      expect(reqRow?.notes).toContain(admin.id);
      expect(reqRow?.notes).not.toContain("alfa@example.test");
      const audits = JSON.stringify(await ctx.appDb.select().from(auditLog));
      expect(audits).not.toContain("alfa@example.test");
      expect(audits).not.toContain("Rua Exclusiva Alfa");
    });

    it("F3a-07 AC-4 & AC-5: open order blocks erasure (admin AND F1-08 self-service); completed order allows idempotent erasure preserving totals/items/consents", async () => {
      const clock = createFixedClock("2026-12-04T12:00:00.000Z");
      const admin = makeStaff("admin");
      const { unitA, productId } = await seedTwoUnitsAndProduct(admin);

      const password = "CustomerErase!2026";
      const cust = await createCustomerWithAccount({
        name: "Cliente Apagar",
        email: "apagar@example.test",
        password,
        clock,
      });

      // Create an OPEN order (PENDING_CONFIRMATION)
      const openOrd = await placeAndCompleteOrder({
        unitId: unitA.id,
        productId,
        admin,
        actor: cust.actor,
        contactName: "Cliente Apagar",
        contactEmail: "apagar@example.test",
        contactPhone: "48999993333",
        customerNote: "Entregar com cuidado",
        complete: false,
        clock,
      });

      // Mint an access token to verify it gets revoked on erasure
      await mintAccessToken(ctx.appDb, openOrd.id, {
        scopes: ["view"],
        ttlMs: 3600_000,
        label: "test",
        clock,
      });

      // AC-5: Self-service erasure (F1-08) is BLOCKED while order is open
      const selfBlocked = await eraseCustomerAccount(
        cust.actor,
        { currentPassword: password, confirmation: "EXCLUIR" },
        { db: ctx.appDb, clock, secret: TEST_SECRET },
      );
      expect(isErr(selfBlocked)).toBe(true);
      if (isErr(selfBlocked)) {
        expect(selfBlocked.error.code).toBe("ERASURE_BLOCKED");
        expect(selfBlocked.error.message).toMatch(/pedidos em aberto/i);
      }

      // AC-5: Admin erasure is ALSO BLOCKED while order is open
      const reqRes = await submitPrivacyRequest(
        cust.actor,
        { type: "erasure" },
        { db: ctx.appDb },
      );
      expect(isOk(reqRes)).toBe(true);
      if (!isOk(reqRes)) return;

      const adminBlocked = await processAdminPrivacyErasure(
        admin,
        {
          requestId: reqRes.value.id,
          verificationMethod: "e-mail confirmado",
        },
        { db: ctx.appDb, clock, secret: TEST_SECRET },
      );
      expect(isErr(adminBlocked)).toBe(true);
      if (isErr(adminBlocked)) {
        expect(adminBlocked.error.code).toBe("ERASURE_BLOCKED");
      }

      // Complete the order -> now terminal
      expect(isOk(await confirmOrder(admin, openOrd.id, { db: ctx.appDb, clock }))).toBe(true);
      expect(isOk(await startPreparing(admin, openOrd.id, { db: ctx.appDb, clock }))).toBe(true);
      expect(isOk(await markReady(admin, openOrd.id, { db: ctx.appDb, clock }))).toBe(true);
      expect(
        isOk(
          await recordStorePayment(
            admin,
            { orderId: openOrd.id, method: "pix", amountCents: openOrd.totalCents },
            { db: ctx.appDb, clock },
          ),
        ),
      ).toBe(true);
      expect(isOk(await completeOrder(admin, openOrd.id, { db: ctx.appDb, clock }))).toBe(true);

      // AC-4: Admin erasure now succeeds
      const erased = await processAdminPrivacyErasure(
        admin,
        {
          requestId: reqRes.value.id,
          verificationMethod: "e-mail confirmado",
        },
        { db: ctx.appDb, clock, secret: TEST_SECRET },
      );
      expect(isOk(erased)).toBe(true);

      // Account anonymized, sessions/accounts/addresses deleted
      const [userAfter] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.id, cust.actor.id));
      expect(userAfter?.name).toBe("Cliente removido");
      expect(userAfter?.email).toBe(`deleted+${cust.actor.id}@invalid`);
      expect(userAfter?.anonymizedAt).not.toBeNull();
      expect(
        await ctx.appDb
          .select()
          .from(customerAccount)
          .where(eq(customerAccount.userId, cust.actor.id)),
      ).toHaveLength(0);
      expect(
        await ctx.appDb
          .select()
          .from(customerSession)
          .where(eq(customerSession.userId, cust.actor.id)),
      ).toHaveLength(0);
      expect(
        await ctx.appDb
          .select()
          .from(customerAddress)
          .where(eq(customerAddress.customerId, cust.actor.id)),
      ).toHaveLength(0);

      // Order PII anonymized, totals/items/status PRESERVED, tokens revoked
      const [ordAfter] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, openOrd.id));
      expect(ordAfter?.contactName).toBe(ANONYMIZED_CONTACT_NAME);
      expect(ordAfter?.contactEmail).toBe(ANONYMIZED_CONTACT_EMAIL);
      expect(ordAfter?.contactPhone).toBe("");
      expect(ordAfter?.deliveryAddress).toBeNull();
      expect(ordAfter?.customerNote).toBeNull();
      expect(ordAfter?.invoiceCpfEnc).toBeNull();
      expect(ordAfter?.totalCents).toBe(openOrd.totalCents);
      expect(ordAfter?.status).toBe("COMPLETED");

      const itemsAfter = await ctx.appDb
        .select()
        .from(orderItem)
        .where(eq(orderItem.orderId, openOrd.id));
      expect(itemsAfter).toHaveLength(1);
      expect(itemsAfter[0]?.quantity).toBe(2);

      const tokensAfter = await ctx.appDb
        .select()
        .from(orderAccessToken)
        .where(eq(orderAccessToken.orderId, openOrd.id));
      expect(tokensAfter.every((t) => t.revokedAt !== null)).toBe(true);

      // Consents remain untouched
      const consentsAfter = await ctx.appDb.select().from(consent);
      expect(consentsAfter.length).toBeGreaterThanOrEqual(2);

      // privacy_request contact_email pseudonymized
      const [reqAfter] = await ctx.appDb
        .select()
        .from(privacyRequest)
        .where(eq(privacyRequest.id, reqRes.value.id));
      expect(reqAfter?.contactEmail).toMatch(/^hmac:[0-9a-f]{32}$/);

      // AC-4: Re-execution is idempotent (both admin command and direct order eraser)
      const reRunAdmin = await processAdminPrivacyErasure(
        admin,
        {
          requestId: reqRes.value.id,
          verificationMethod: "reexecucao",
        },
        { db: ctx.appDb, clock, secret: TEST_SECRET },
      );
      expect(isOk(reRunAdmin)).toBe(true);
      if (isOk(reRunAdmin)) {
        expect(reRunAdmin.value.alreadyDone).toBe(true);
      }

      const reRunOrderEraser = await eraseOrderSubjectData(
        ctx.appDb,
        { customerId: cust.actor.id, contactEmail: "apagar@example.test" },
        clock.now(),
      );
      expect(reRunOrderEraser.anonymizedCount).toBe(0);
    });

    it("F3a-07 AC-7: attendant is denied /admin/clientes and /admin/privacidade; manager is denied /admin/privacidade", async () => {
      const clock = createFixedClock("2026-12-04T12:00:00.000Z");
      const admin = makeStaff("admin");
      const { unitA } = await seedTwoUnitsAndProduct(admin);
      const attendant = makeStaff("attendant", [unitA.id]);
      const manager = makeStaff("manager", [unitA.id]);

      expect(
        isErr(await listAdminCustomers(attendant, {}, { db: ctx.appDb })),
      ).toBe(true);
      expect(
        isErr(
          await getAdminCustomerDetail(attendant, randomUUID(), {
            db: ctx.appDb,
          }),
        ),
      ).toBe(true);

      for (const deniedActor of [attendant, manager]) {
        expect(
          isErr(
            await listAdminPrivacyRequests(deniedActor, {}, { db: ctx.appDb }),
          ),
        ).toBe(true);
        expect(
          isErr(
            await processAdminPrivacyExport(
              deniedActor,
              {
                requestId: randomUUID(),
                verificationMethod: "teste",
              },
              { db: ctx.appDb, clock },
            ),
          ),
        ).toBe(true);
        expect(
          isErr(
            await processAdminPrivacyErasure(
              deniedActor,
              {
                requestId: randomUUID(),
                verificationMethod: "teste",
              },
              { db: ctx.appDb, clock, secret: TEST_SECRET },
            ),
          ),
        ).toBe(true);
        expect(
          isErr(
            await rejectAdminPrivacyRequest(
              deniedActor,
              {
                requestId: randomUUID(),
                reason: "sem permissao",
              },
              { db: ctx.appDb, clock },
            ),
          ),
        ).toBe(true);
      }
    });
  },
);
