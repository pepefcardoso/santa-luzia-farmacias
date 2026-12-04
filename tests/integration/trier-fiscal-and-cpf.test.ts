import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireOrderEmailHandler } from "@/app/_composition/jobs";
import { auditLog, domainEvent } from "@/lib/db/schema";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import {
  createCategory,
  createProduct,
  publishProduct,
  updateProductPrice,
} from "@/modules/catalog/commands";
import type { StaffActor } from "@/modules/identity/dto";
import { ANON_ACTOR } from "@/modules/identity/queries";
import { applyStock } from "@/modules/inventory/commands";
import { createJobQueue } from "@/modules/jobs/commands";
import { job } from "@/modules/jobs/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import {
  completeOrder,
  confirmOrder,
  markOrderEnteredInTrier,
  markOrderInvoicedInTrier,
  markReady,
  placeOrder,
  recordStorePayment,
  revealOrderCpf,
  revertOrderFiscalStatus,
  reviseOrder,
  startPreparing,
} from "@/modules/orders/commands";
import {
  computeNfeCheckDigit,
  formatCpf,
  formatTrierLaunchText,
} from "@/modules/orders/dto";
import {
  getPublicOrderByViewer,
  getStaffOrderDetail,
  listStaffOrders,
} from "@/modules/orders/queries";
import { order } from "@/modules/orders/schema";
import { consent } from "@/modules/privacy/schema";
import { setSetting } from "@/modules/settings/commands";
import { resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

const TEST_COOKIE_SECRET =
  "integration-test-f3a05-trier-cookie-secret-32-chars!!";
const TEST_ENCRYPTION_KEY = randomBytes(32);

function makeSyntheticCpf(base9: string): string {
  let s1 = 0;
  for (let i = 0; i < 9; i++) {
    s1 += Number(base9[i]) * (10 - i);
  }
  const r1 = (s1 * 10) % 11;
  const d1 = r1 === 10 ? 0 : r1;

  let s2 = 0;
  for (let i = 0; i < 9; i++) {
    s2 += Number(base9[i]) * (11 - i);
  }
  s2 += d1 * 2;
  const r2 = (s2 * 10) % 11;
  const d2 = r2 === 10 ? 0 : r2;
  return `${base9}${d1}${d2}`;
}

function makeSyntheticNfeKey(first43: string): string {
  return `${first43}${computeNfeCheckDigit(first43)}`;
}

function makeStaff(
  role: "attendant" | "manager" | "admin",
  unitIds: string[],
): StaffActor {
  return {
    realm: "staff",
    id: randomUUID(),
    name: `Staff ${role}`,
    email: `${role}-${randomUUID().slice(0, 6)}@santaluzia.test`,
    role,
    unitIds,
    isAdmin: role === "admin",
  };
}

async function setStoreEnabled(ctx: IntegrationDbContext, enabled: boolean) {
  await ctx.migratorPool.query(
    `INSERT INTO "app_setting" ("key", "scope", "scope_id", "value", "version")
     VALUES ('store.enabled', 'global', '00000000-0000-0000-0000-000000000000', $1::jsonb, 1)
     ON CONFLICT ("key", "scope", "scope_id") DO UPDATE SET "value" = $1::jsonb`,
    [JSON.stringify(enabled)],
  );
}

async function seedUnitAndProducts(
  ctx: IntegrationDbContext,
  admin: StaffActor,
  unitSlug: "km60" | "morrotes" = "km60",
) {
  const unitRes = await ctx.migratorPool.query<{ id: string }>(
    `SELECT id FROM "unit" WHERE "slug" = $1 LIMIT 1`,
    [unitSlug],
  );
  const unitId = unitRes.rows[0]!.id;

  await ctx.migratorPool.query(
    `INSERT INTO "unit_profile" ("unit_id", "address_line", "neighborhood", "city", "state", "cep", "phone", "whatsapp")
     VALUES ($1, 'Rod. Norberto Brunato, 123', 'KM 60', 'Tubarão', 'SC', '88708-000', '(48) 3622-0001', '5548999990001')
     ON CONFLICT ("unit_id") DO NOTHING`,
    [unitId],
  );

  await setStoreEnabled(ctx, true);
  await setSetting(admin, "checkout.enabled", true, {
    unitId,
    db: ctx.appDb,
  });

  const cat = await createCategory(
    admin,
    {
      name: `Perfumaria ${randomUUID().slice(0, 6)}`,
      sellable: true,
      requiresReview: false,
      published: true,
    },
    { db: ctx.appDb },
  );
  if (isErr(cat)) throw new Error(cat.error.message);

  const createAndPublish = async (
    name: string,
    trierCode: number,
    ean: string,
    priceCents: number,
  ) => {
    const prod = await createProduct(
      admin,
      {
        name,
        description:
          "Produto de perfumaria e higiene pessoal para testes automatizados F3a-05.",
        categoryId: cat.value.id,
        ean,
        trierCode,
        maxPerCart: 10,
      },
      { db: ctx.appDb },
    );
    if (isErr(prod)) throw new Error(prod.error.message);

    const priceRes = await updateProductPrice(
      admin,
      { productId: prod.value.id, priceCents },
      { db: ctx.appDb },
    );
    if (isErr(priceRes)) throw new Error(priceRes.error.message);

    await ctx.migratorPool.query(
      `INSERT INTO "product_image" ("product_id", "storage_key", "width", "height", "alt", "sort", "is_primary")
       VALUES ($1, $2, 800, 800, 'Imagem teste', 0, true)`,
      [prod.value.id, `products/${prod.value.id}/main.webp`],
    );

    const pub = await publishProduct(
      admin,
      { productId: prod.value.id },
      { db: ctx.appDb },
    );
    if (isErr(pub)) throw new Error(pub.error.message);

    await applyStock(ctx.appDb, {
      unitId,
      productId: prod.value.id,
      newOnHand: 20,
      reason: "MANUAL_EDIT",
      actorId: admin.id,
    });

    return prod.value;
  };

  const p1 = await createAndPublish(
    "Protetor Solar FPS 50",
    501,
    "7891000000502",
    4590,
  );
  const p2 = await createAndPublish(
    "Sabonete Hidratante 200ml",
    502,
    "7891000000519",
    1990,
  );

  return { unitId, unitSlug, p1, p2 };
}

describe.skipIf(!hasDatabase)(
  "F3a-05 Trier Launch, Fiscal Track, and Invoice CPF (integration)",
  () => {
    let ctx: IntegrationDbContext;
    const admin = makeStaff("admin", []);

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

    it("AC-2 & AC-3: synthetic CPF never leaks into DB plaintext, logs, audit_log, domain_event, jobs, emails, or public order; revealOrderCpf audits without value", async () => {
      const { unitId, unitSlug, p1 } = await seedUnitAndProducts(ctx, admin);
      const attendant = makeStaff("attendant", [unitId]);

      const syntheticCpfDigits = makeSyntheticCpf("529982247");
      const syntheticCpfFormatted = formatCpf(syntheticCpfDigits);

      const logLines: string[] = [];
      const logStream = new Writable({
        write(chunk, _enc, cb) {
          logLines.push(chunk.toString("utf8"));
          cb();
        },
      });
      const testLogger = createLogger({
        level: "debug",
        destination: logStream,
      });

      const memoryTransport = new MemoryTransport();
      const queue = createJobQueue({ db: ctx.appDb, logger: testLogger });
      wireOrderEmailHandler(queue, {
        db: ctx.appDb,
        sendEmailDeps: {
          transport: memoryTransport,
          from: "Santa Luzia <nao-responda@example.test>",
          baseUrl: "http://localhost:3000",
          logger: testLogger,
        },
      });

      const placed = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente CPF Teste",
            email: "cpf.teste@example.test",
            phone: "(48) 99999-1111",
          },
          invoiceCpf: syntheticCpfFormatted,
          acceptInvoiceCpfConsent: true,
          acceptTerms: true,
          items: [{ productId: p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          jobQueue: queue,
          cookieSecret: TEST_COOKIE_SECRET,
          encryptionKey: TEST_ENCRYPTION_KEY,
        },
      );
      expect(isOk(placed)).toBe(true);
      if (!isOk(placed)) return;

      // Drain email jobs so transactional emails are generated and captured
      await queue.runOnce({ db: ctx.appDb, maxJobs: 10 });

      // Verify order row stores encrypted ciphertext (v1:...), never raw/formatted CPF
      const [orderRow] = await ctx.appDb
        .select()
        .from(order)
        .where(eq(order.id, placed.value.orderId));
      expect(orderRow?.invoiceCpfEnc).toMatch(/^v1:/);
      expect(orderRow?.invoiceCpfEnc).not.toContain(syntheticCpfDigits);
      expect(orderRow?.invoiceCpfEnc).not.toContain(syntheticCpfFormatted);

      // Verify staff detail does NOT include raw CPF, only hasInvoiceCpf: true
      const staffDetail = await getStaffOrderDetail(
        attendant,
        placed.value.orderNumber,
        { db: ctx.appDb },
      );
      expect(isOk(staffDetail)).toBe(true);
      if (!isOk(staffDetail)) return;
      expect(staffDetail.value.hasInvoiceCpf).toBe(true);
      expect(JSON.stringify(staffDetail.value)).not.toContain(
        syntheticCpfDigits,
      );
      expect(JSON.stringify(staffDetail.value)).not.toContain(
        syntheticCpfFormatted,
      );

      // AC-3: revealOrderCpf returns exact CPF and records audit_log without CPF value
      const revealed = await revealOrderCpf(
        attendant,
        { orderId: placed.value.orderId },
        { db: ctx.appDb, encryptionKey: TEST_ENCRYPTION_KEY },
      );
      expect(isOk(revealed)).toBe(true);
      if (!isOk(revealed)) return;
      expect(revealed.value.cpfDigits).toBe(syntheticCpfDigits);
      expect(revealed.value.cpfFormatted).toBe(syntheticCpfFormatted);

      const revealAudits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, "order.cpf_revealed"),
            eq(auditLog.entityId, placed.value.orderId),
          ),
        );
      expect(revealAudits).toHaveLength(1);
      expect(revealAudits[0]?.actorId).toBe(attendant.id);
      expect(revealAudits[0]?.unitId).toBe(unitId);

      // AC-2 automated scan across logs, audit_log, domain_event, jobs, emails, and public order
      const [audits, events, jobs, publicRes] = await Promise.all([
        ctx.appDb.select().from(auditLog),
        ctx.appDb.select().from(domainEvent),
        ctx.appDb.select().from(job),
        getPublicOrderByViewer(
          placed.value.publicId,
          {
            orderId: placed.value.orderId,
            publicId: placed.value.publicId,
            scopes: ["view"],
            via: "token",
          },
          { db: ctx.appDb },
        ),
      ]);

      const corpora: Array<[string, string]> = [
        ["logs", logLines.join("\n")],
        ["audit_log", JSON.stringify(audits)],
        ["domain_event", JSON.stringify(events)],
        ["job", JSON.stringify(jobs)],
        ["emails", JSON.stringify(memoryTransport.sent)],
        ["public_order", JSON.stringify(publicRes)],
      ];

      for (const [label, body] of corpora) {
        expect(body, `CPF digits leaked into ${label}`).not.toContain(
          syntheticCpfDigits,
        );
        expect(body, `Formatted CPF leaked into ${label}`).not.toContain(
          syntheticCpfFormatted,
        );
      }
    });

    it("AC-4 & AC-5: fiscal transitions respect order, validate 44-digit NF-e key, require reason on revert, and update listStaffOrders fiscalPendingOnly filter", async () => {
      const { unitId, unitSlug, p1 } = await seedUnitAndProducts(ctx, admin);
      const attendant = makeStaff("attendant", [unitId]);

      const placed = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Fiscal",
            email: "fiscal@example.test",
            phone: "(48) 99999-2222",
          },
          acceptTerms: true,
          items: [{ productId: p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
        },
      );
      expect(isOk(placed)).toBe(true);
      if (!isOk(placed)) return;
      const orderId = placed.value.orderId;

      // Before confirmation, order is NOT in fiscalPendingOnly filter
      const beforeConfirmList = await listStaffOrders(
        attendant,
        { unitId, fiscalPendingOnly: true },
        { db: ctx.appDb },
      );
      expect(isOk(beforeConfirmList)).toBe(true);
      if (isOk(beforeConfirmList)) {
        expect(beforeConfirmList.value.items).toHaveLength(0);
        expect(beforeConfirmList.value.fiscalPendingCount).toBe(0);
      }

      // Confirm order -> now appears in fiscalPendingOnly filter
      const confirmed = await confirmOrder(attendant, orderId, {
        db: ctx.appDb,
      });
      expect(isOk(confirmed)).toBe(true);

      const afterConfirmList = await listStaffOrders(
        attendant,
        { unitId, fiscalPendingOnly: true },
        { db: ctx.appDb },
      );
      expect(isOk(afterConfirmList)).toBe(true);
      if (isOk(afterConfirmList)) {
        expect(afterConfirmList.value.items.map((i) => i.id)).toContain(
          orderId,
        );
        expect(afterConfirmList.value.fiscalPendingCount).toBe(1);
      }

      // AC-5: cannot jump directly from not_entered -> invoiced
      const skipEntered = await markOrderInvoicedInTrier(
        attendant,
        { orderId, trierInvoiceNumber: "NF-001" },
        { db: ctx.appDb },
      );
      expect(isErr(skipEntered)).toBe(true);
      if (isErr(skipEntered)) {
        expect(skipEntered.error.code).toBe("InvalidTransition");
      }

      // not_entered -> entered
      const entered = await markOrderEnteredInTrier(
        attendant,
        { orderId, trierSaleNumber: "VND-9901" },
        { db: ctx.appDb },
      );
      expect(isOk(entered)).toBe(true);
      if (isOk(entered)) {
        expect(entered.value.fiscalStatus).toBe("entered");
        expect(entered.value.trierSaleNumber).toBe("VND-9901");
      }

      // Once entered, order disappears from fiscalPendingOnly filter
      const afterEnteredList = await listStaffOrders(
        attendant,
        { unitId, fiscalPendingOnly: true },
        { db: ctx.appDb },
      );
      expect(isOk(afterEnteredList)).toBe(true);
      if (isOk(afterEnteredList)) {
        expect(afterEnteredList.value.items).toHaveLength(0);
        expect(afterEnteredList.value.fiscalPendingCount).toBe(0);
      }

      // AC-4: invalid 44-digit NF-e key is rejected
      const base43 = "4226120000000000019155001000000123100000123";
      const validKey = makeSyntheticNfeKey(base43);
      const invalidKey = `${base43}${(Number(validKey[43]) + 1) % 10}`;

      const badKeyRes = await markOrderInvoicedInTrier(
        attendant,
        {
          orderId,
          trierInvoiceNumber: "NF-001",
          trierInvoiceKey: invalidKey,
        },
        { db: ctx.appDb },
      );
      expect(isErr(badKeyRes)).toBe(true);
      if (isErr(badKeyRes)) {
        expect(badKeyRes.error.code).toBe("ValidationError");
      }

      // AC-4: valid 44-digit NF-e key is accepted
      const invoiced = await markOrderInvoicedInTrier(
        attendant,
        {
          orderId,
          trierInvoiceNumber: "NF-001",
          trierInvoiceKey: validKey,
        },
        { db: ctx.appDb },
      );
      expect(isOk(invoiced)).toBe(true);
      if (isOk(invoiced)) {
        expect(invoiced.value.fiscalStatus).toBe("invoiced");
        expect(invoiced.value.trierInvoiceKey).toBe(validKey);
      }

      // AC-5: revert without reason is rejected
      const noReason = await revertOrderFiscalStatus(
        attendant,
        { orderId, reason: "  " },
        { db: ctx.appDb },
      );
      expect(isErr(noReason)).toBe(true);
      if (isErr(noReason)) {
        expect(noReason.error.code).toBe("ValidationError");
      }

      // AC-5: revert invoiced -> entered with reason succeeds & records audit_log + domain_event
      const reverted1 = await revertOrderFiscalStatus(
        attendant,
        { orderId, reason: "Número da NF digitado errado" },
        { db: ctx.appDb },
      );
      expect(isOk(reverted1)).toBe(true);
      if (isOk(reverted1)) {
        expect(reverted1.value.fiscalStatus).toBe("entered");
        expect(reverted1.value.trierSaleNumber).toBe("VND-9901");
        expect(reverted1.value.trierInvoiceNumber).toBeNull();
      }

      // Revert entered -> not_entered
      const reverted2 = await revertOrderFiscalStatus(
        attendant,
        { orderId, reason: "Venda cancelada no PDV Trier" },
        { db: ctx.appDb },
      );
      expect(isOk(reverted2)).toBe(true);
      if (isOk(reverted2)) {
        expect(reverted2.value.fiscalStatus).toBe("not_entered");
        expect(reverted2.value.trierSaleNumber).toBeNull();
      }

      const revertAudits = await ctx.appDb
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, "order.fiscal_reverted"),
            eq(auditLog.entityId, orderId),
          ),
        );
      expect(revertAudits).toHaveLength(2);

      const fiscalEvents = await ctx.appDb
        .select()
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.eventType, "order.fiscal_updated"),
            eq(domainEvent.aggregateId, orderId),
          ),
        );
      expect(fiscalEvents).toHaveLength(4);
    });

    it("AC-6: 'Copiar tudo' reflects exact post-revision items and quantities", async () => {
      const { unitId, unitSlug, p1, p2 } = await seedUnitAndProducts(
        ctx,
        admin,
      );
      const attendant = makeStaff("attendant", [unitId]);

      const placed = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Revisao",
            email: "revisao@example.test",
            phone: "(48) 99999-3333",
          },
          acceptTerms: true,
          items: [
            { productId: p1.id, qty: 3 },
            { productId: p2.id, qty: 2 },
          ],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
        },
      );
      expect(isOk(placed)).toBe(true);
      if (!isOk(placed)) return;

      const beforeDetail = await getStaffOrderDetail(
        attendant,
        placed.value.orderNumber,
        { db: ctx.appDb },
      );
      expect(isOk(beforeDetail)).toBe(true);
      if (!isOk(beforeDetail)) return;

      const item1 = beforeDetail.value.items.find((i) => i.productId === p1.id)!;
      const item2 = beforeDetail.value.items.find((i) => i.productId === p2.id)!;

      // Revise: reduce p1 from 3 -> 1, remove p2 (2 -> 0)
      const revised = await reviseOrder(
        attendant,
        {
          orderId: placed.value.orderId,
          expectedRevision: 0,
          reasonCode: "out_of_stock",
          adjustments: [
            { itemId: item1.id, newQuantity: 1 },
            { itemId: item2.id, newQuantity: 0 },
          ],
        },
        { db: ctx.appDb },
      );
      expect(isOk(revised)).toBe(true);

      const afterDetail = await getStaffOrderDetail(
        attendant,
        placed.value.orderNumber,
        { db: ctx.appDb },
      );
      expect(isOk(afterDetail)).toBe(true);
      if (!isOk(afterDetail)) return;

      const copyText = formatTrierLaunchText({
        number: afterDetail.value.number,
        createdAt: afterDetail.value.createdAt,
        unitName: afterDetail.value.unitName,
        fulfillmentType: afterDetail.value.fulfillmentType,
        paymentMode: afterDetail.value.paymentMode,
        storePaymentMethod: afterDetail.value.storePaymentMethod,
        storePaymentAmountCents: afterDetail.value.storePaymentAmountCents,
        contactName: afterDetail.value.contact.name,
        contactPhone: afterDetail.value.contact.phone,
        deliveryAddress: afterDetail.value.deliveryAddress,
        hasInvoiceCpf: afterDetail.value.hasInvoiceCpf,
        subtotalCents: afterDetail.value.subtotalCents,
        discountCents: afterDetail.value.discountCents,
        shippingCents: afterDetail.value.shippingCents,
        totalCents: afterDetail.value.totalCents,
        items: afterDetail.value.items,
      });

      expect(copyText).toContain("TRIER: 501");
      expect(copyText).toContain("Qtd: 1");
      expect(copyText).toContain("45,90");
      expect(copyText).not.toContain("TRIER: 502");
      expect(copyText).not.toContain("Sabonete Hidratante 200ml");
    });

    it("AC-7: cross-unit staff receives NotFound (404) on detail, fiscal actions, and revealOrderCpf", async () => {
      const km60 = await seedUnitAndProducts(ctx, admin, "km60");
      const morrotesRes = await ctx.migratorPool.query<{ id: string }>(
        `SELECT id FROM "unit" WHERE "slug" = 'morrotes' LIMIT 1`,
      );
      const morrotesId = morrotesRes.rows[0]!.id;
      const otherUnitStaff = makeStaff("attendant", [morrotesId]);

      const placed = await placeOrder(
        {
          unitSlug: "km60",
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente KM60",
            email: "km60@example.test",
            phone: "(48) 99999-4444",
          },
          invoiceCpf: makeSyntheticCpf("111444777"),
          acceptInvoiceCpfConsent: true,
          acceptTerms: true,
          items: [{ productId: km60.p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
          encryptionKey: TEST_ENCRYPTION_KEY,
        },
      );
      expect(isOk(placed)).toBe(true);
      if (!isOk(placed)) return;

      const detailRes = await getStaffOrderDetail(
        otherUnitStaff,
        placed.value.orderNumber,
        { db: ctx.appDb },
      );
      expect(isErr(detailRes) && detailRes.error.code).toBe("NotFound");

      const enterRes = await markOrderEnteredInTrier(
        otherUnitStaff,
        { orderId: placed.value.orderId, trierSaleNumber: "VND-1" },
        { db: ctx.appDb },
      );
      expect(isErr(enterRes) && enterRes.error.code).toBe("NotFound");

      const revealRes = await revealOrderCpf(
        otherUnitStaff,
        { orderId: placed.value.orderId },
        { db: ctx.appDb, encryptionKey: TEST_ENCRYPTION_KEY },
      );
      expect(isErr(revealRes) && revealRes.error.code).toBe("NotFound");
    });

    it("AC-8: fiscal_status = not_entered NEVER blocks order completion", async () => {
      const { unitId, unitSlug, p1 } = await seedUnitAndProducts(ctx, admin);
      const attendant = makeStaff("attendant", [unitId]);

      const placed = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Cliente Fulfillment",
            email: "fulfill@example.test",
            phone: "(48) 99999-5555",
          },
          acceptTerms: true,
          items: [{ productId: p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
        },
      );
      expect(isOk(placed)).toBe(true);
      if (!isOk(placed)) return;

      const orderId = placed.value.orderId;
      expect(isOk(await confirmOrder(attendant, orderId, { db: ctx.appDb }))).toBe(true);
      expect(isOk(await startPreparing(attendant, orderId, { db: ctx.appDb }))).toBe(true);
      expect(isOk(await markReady(attendant, orderId, { db: ctx.appDb }))).toBe(true);
      expect(
        isOk(
          await recordStorePayment(
            attendant,
            { orderId, method: "pix", amountCents: 4590 },
            { db: ctx.appDb },
          ),
        ),
      ).toBe(true);

      const completed = await completeOrder(attendant, orderId, {
        db: ctx.appDb,
      });
      expect(isOk(completed)).toBe(true);
      if (isOk(completed)) {
        expect(completed.value.status).toBe("COMPLETED");
        expect(completed.value.fiscalStatus).toBe("not_entered");
      }
    });

    it("AC-9: checkout without CPF works; invalid CPF or missing CPF consent is rejected; valid CPF records invoice_cpf consent", async () => {
      const { unitSlug, p1 } = await seedUnitAndProducts(ctx, admin);

      // 1. Without CPF -> succeeds, no invoice_cpf consent
      const noCpf = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Sem CPF",
            email: "semcpf@example.test",
            phone: "(48) 99999-6666",
          },
          acceptTerms: true,
          items: [{ productId: p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
        },
      );
      expect(isOk(noCpf)).toBe(true);
      if (isOk(noCpf)) {
        const cpfConsents = await ctx.appDb
          .select()
          .from(consent)
          .where(
            and(
              eq(consent.subjectRef, noCpf.value.orderId),
              eq(consent.purpose, "invoice_cpf"),
            ),
          );
        expect(cpfConsents).toHaveLength(0);
      }

      // 2. Invalid CPF -> rejected clearly
      const invalidCpf = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "CPF Invalido",
            email: "cpfinvalido@example.test",
            phone: "(48) 99999-7777",
          },
          invoiceCpf: "111.111.111-11",
          acceptInvoiceCpfConsent: true,
          acceptTerms: true,
          items: [{ productId: p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
          encryptionKey: TEST_ENCRYPTION_KEY,
        },
      );
      expect(isErr(invalidCpf)).toBe(true);
      if (isErr(invalidCpf)) {
        expect(invalidCpf.error.code).toBe("ValidationError");
        expect(invalidCpf.error.message).toMatch(/CPF inválido/i);
      }

      // 3. Valid CPF without specific consent -> rejected
      const validCpf = makeSyntheticCpf("390533447");
      const missingConsent = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Sem Consentimento",
            email: "semconsent@example.test",
            phone: "(48) 99999-8888",
          },
          invoiceCpf: validCpf,
          acceptInvoiceCpfConsent: false,
          acceptTerms: true,
          items: [{ productId: p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
          encryptionKey: TEST_ENCRYPTION_KEY,
        },
      );
      expect(isErr(missingConsent)).toBe(true);
      if (isErr(missingConsent)) {
        expect(missingConsent.error.code).toBe("ValidationError");
        expect(missingConsent.error.message).toMatch(/consentimento/i);
      }

      // 4. Valid CPF + specific consent -> succeeds and records invoice_cpf consent
      const withCpf = await placeOrder(
        {
          unitSlug,
          fulfillmentType: "pickup",
          paymentMode: "pay_at_store",
          contact: {
            name: "Com CPF",
            email: "comcpf@example.test",
            phone: "(48) 99999-9999",
          },
          invoiceCpf: validCpf,
          acceptInvoiceCpfConsent: true,
          acceptTerms: true,
          items: [{ productId: p1.id, qty: 1 }],
          idempotencyKey: randomUUID(),
        },
        {
          db: ctx.appDb,
          actor: ANON_ACTOR,
          cookieSecret: TEST_COOKIE_SECRET,
          encryptionKey: TEST_ENCRYPTION_KEY,
        },
      );
      expect(isOk(withCpf)).toBe(true);
      if (isOk(withCpf)) {
        const cpfConsents = await ctx.appDb
          .select()
          .from(consent)
          .where(
            and(
              eq(consent.subjectRef, withCpf.value.orderId),
              eq(consent.purpose, "invoice_cpf"),
            ),
          );
        expect(cpfConsents).toHaveLength(1);
        expect(cpfConsents[0]?.granted).toBe(true);
      }
    });
  },
);
