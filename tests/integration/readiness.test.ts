import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  LEGAL_DOCUMENTS,
  type LegalDocumentKey,
  type LegalDocumentMeta,
} from "@/lib/legal-documents";
import { isErr, isOk } from "@/lib/result";
import { signUpCustomer } from "@/modules/identity/commands";
import { createCustomerAuth } from "@/modules/identity/customer-auth";
import type { StaffActor } from "@/modules/identity/dto";
import { customerUser } from "@/modules/identity/schema";
import { MemoryTransport } from "@/modules/notifications/transport";
import { consent } from "@/modules/privacy/schema";
import {
  replaceUnitHours,
  setSetting,
  updateUnitProfile,
} from "@/modules/settings/commands";
import {
  evaluateStoreReadiness,
  getSetting,
} from "@/modules/settings/queries";
import { makeUnitWithProfile, resetDatabase } from "./helpers";
import { setupIntegrationDb, type IntegrationDbContext } from "./setup";

const hasDatabase = Boolean(
  process.env.DATABASE_URL && process.env.DATABASE_MIGRATOR_URL,
);

function makeAdminActor(): StaffActor {
  return {
    realm: "staff",
    id: "00000000-0000-4000-8000-000000000099",
    name: "Admin Teste",
    email: "admin@santaluzia.test",
    role: "admin",
    unitIds: [],
    isAdmin: true,
  };
}

const APPROVED_DOCS: Record<LegalDocumentKey, LegalDocumentMeta> = {
  terms: {
    ...LEGAL_DOCUMENTS.terms,
    version: "2.0",
    status: "approved",
    hasPlaceholders: false,
  },
  privacy: {
    ...LEGAL_DOCUMENTS.privacy,
    version: "2.1",
    status: "approved",
    hasPlaceholders: false,
  },
  returns: {
    ...LEGAL_DOCUMENTS.returns,
    version: "1.5",
    status: "approved",
    hasPlaceholders: false,
  },
};

const PASSING_PROBES = {
  hasSellableCategory: async () => true,
  hasPublishedProductWithImage: async () => true,
  isMailConfigured: () => true,
  hasActiveAdminWith2fa: async () => true,
  cspMode: () => "enforce",
};

describe.skipIf(!hasDatabase)(
  "F2-08 Store readiness guard & legal versions (integration)",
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

    it("F2-08 AC-1 & AC-7: blocks store.enabled when legal fields are missing or versions mismatch", async () => {
      const admin = makeAdminActor();

      // AC-1: empty legal fields -> blocked with list of missing items
      const blockedEmpty = await setSetting(admin, "store.enabled", true, {
        db: ctx.appDb,
        readinessProbes: PASSING_PROBES,
        legalDocuments: APPROVED_DOCS,
      });
      expect(isErr(blockedEmpty)).toBe(true);
      if (isErr(blockedEmpty)) {
        expect(blockedEmpty.error.code).toBe("VALIDATION_ERROR");
        expect(blockedEmpty.error.message).toContain("razão social");
        expect(blockedEmpty.error.message).toContain("CNPJ");
      }

      // Fill all legal fields (using a valid alphanumeric CNPJ) + complete unit + hours
      const unitRow = await makeUnitWithProfile(ctx, {
        slug: "centro-readiness",
      });
      await updateUnitProfile(
        admin,
        {
          unitId: unitRow.id,
          addressLine: "Rua Exemplo, 100",
          neighborhood: "Centro",
          city: "Tubarão",
          state: "SC",
          cep: "88701-000",
          phone: "(48) 3622-0000",
          whatsapp: "(48) 99999-0000",
          email: "centro@santaluzia.test",
          pickupEnabled: true,
          deliveryEnabled: false,
          notes: null,
        },
        { db: ctx.appDb },
      );
      await replaceUnitHours(
        admin,
        {
          unitId: unitRow.id,
          intervals: [{ weekday: 1, opens: "08:00", closes: "18:00" }],
        },
        { db: ctx.appDb },
      );

      await setSetting(admin, "store.legal.legalName", "Santa Luzia Ltda", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.cnpj", "12.ABC.345/01DE-35", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.afe", "AFE-123", { db: ctx.appDb });
      await setSetting(admin, "store.legal.sanitaryLicense", "ALV-2026", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.rtName", "Dra. Maria", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.rtCrf", "CRF-SC 1234", {
        db: ctx.appDb,
      });
      await setSetting(
        admin,
        "store.legal.dpoEmail",
        "dpo@santaluzia.test",
        { db: ctx.appDb },
      );

      // AC-7: configured legal.termsVersion ("1.0") !== CONTENT_VERSION ("2.0") -> blocked
      const blockedVersion = await setSetting(admin, "store.enabled", true, {
        db: ctx.appDb,
        readinessProbes: PASSING_PROBES,
        legalDocuments: APPROVED_DOCS,
      });
      expect(isErr(blockedVersion)).toBe(true);
      if (isErr(blockedVersion)) {
        expect(blockedVersion.error.message).toContain("Termos de Uso");
      }
    });

    it("F2-08 AC-2: enables store when all checks pass; removing a legal field keeps store enabled but flags readiness red", async () => {
      const admin = makeAdminActor();
      const unitRow = await makeUnitWithProfile(ctx, { slug: "oficinas-ready" });
      await updateUnitProfile(
        admin,
        {
          unitId: unitRow.id,
          addressLine: "Av. Exemplo, 200",
          neighborhood: "Oficinas",
          city: "Tubarão",
          state: "SC",
          cep: "88702-000",
          phone: "(48) 3622-1111",
          whatsapp: "(48) 99999-1111",
          email: null,
          pickupEnabled: true,
          deliveryEnabled: false,
          notes: null,
        },
        { db: ctx.appDb },
      );
      await replaceUnitHours(
        admin,
        {
          unitId: unitRow.id,
          intervals: [{ weekday: 2, opens: "08:00", closes: "18:00" }],
        },
        { db: ctx.appDb },
      );

      await setSetting(admin, "store.legal.legalName", "Santa Luzia Ltda", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.cnpj", "11.222.333/0001-81", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.afe", "AFE-123", { db: ctx.appDb });
      await setSetting(admin, "store.legal.sanitaryLicense", "ALV-2026", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.rtName", "Dra. Maria", {
        db: ctx.appDb,
      });
      await setSetting(admin, "store.legal.rtCrf", "CRF-SC 1234", {
        db: ctx.appDb,
      });
      await setSetting(
        admin,
        "store.legal.dpoEmail",
        "dpo@santaluzia.test",
        { db: ctx.appDb },
      );
      await setSetting(admin, "legal.termsVersion", "2.0", { db: ctx.appDb });
      await setSetting(admin, "legal.privacyVersion", "2.1", { db: ctx.appDb });
      await setSetting(admin, "legal.returnsVersion", "1.5", { db: ctx.appDb });

      // Fail-closed: calling setSetting("store.enabled", true) without readinessProbes MUST fail
      const withoutProbes = await setSetting(admin, "store.enabled", true, {
        db: ctx.appDb,
        legalDocuments: APPROVED_DOCS,
      });
      expect(isErr(withoutProbes)).toBe(true);
      if (isErr(withoutProbes)) {
        expect(withoutProbes.error.code).toBe("VALIDATION_ERROR");
      }

      const enabled = await setSetting(admin, "store.enabled", true, {
        db: ctx.appDb,
        readinessProbes: PASSING_PROBES,
        legalDocuments: APPROVED_DOCS,
      });
      expect(isOk(enabled)).toBe(true);
      expect(
        await getSetting("store.enabled", { db: ctx.appDb, fresh: true }),
      ).toBe(true);

      // Removing a legal field does NOT disable the store, but readiness reports red
      await setSetting(admin, "store.legal.legalName", null, { db: ctx.appDb });
      expect(
        await getSetting("store.enabled", { db: ctx.appDb, fresh: true }),
      ).toBe(true);

      const report = await evaluateStoreReadiness({
        db: ctx.appDb,
        probes: PASSING_PROBES,
        legalDocuments: APPROVED_DOCS,
      });
      expect(report.ready).toBe(false);
      expect(report.blockers.find((b) => b.id === "legal_data")?.ok).toBe(
        false,
      );
    });

    it("F2-08 AC-5 & AC-10: customer signup records terms_version and privacy_version from app_setting", async () => {
      const admin = makeAdminActor();
      await setSetting(admin, "legal.termsVersion", "3.4", { db: ctx.appDb });
      await setSetting(admin, "legal.privacyVersion", "4.2", { db: ctx.appDb });

      const auth = createCustomerAuth({
        db: ctx.appDb,
        secret: "integration-test-customer-secret-32-chars!!",
        baseUrl: "http://127.0.0.1:3000",
        useSecureCookies: false,
        includeNextCookies: false,
        emailTransport: new MemoryTransport(),
        emailFrom: "Santa Luzia <nao-responda@example.test>",
      });

      const res = await signUpCustomer(
        {
          name: "Cliente Versao",
          email: "versao@example.test",
          password: "CustomerPassword!2026",
          acceptTerms: true,
          marketingEmail: true,
        },
        { auth, db: ctx.appDb },
      );
      expect(isOk(res)).toBe(true);

      const [user] = await ctx.appDb
        .select()
        .from(customerUser)
        .where(eq(customerUser.email, "versao@example.test"));
      expect(user?.termsVersion).toBe("3.4");
      expect(user?.privacyVersion).toBe("4.2");

      const consents = await ctx.appDb
        .select()
        .from(consent)
        .where(eq(consent.subjectRef, user!.id));
      expect(
        consents.find((c) => c.purpose === "terms")?.documentVersion,
      ).toBe("3.4");
      expect(
        consents.find((c) => c.purpose === "privacy")?.documentVersion,
      ).toBe("4.2");
    });

    it("FX4: readiness reports payment_method_enabled blocker when payAtStore, pix, and card are all disabled", async () => {
      const admin = makeAdminActor();
      await setSetting(admin, "payment.payAtStoreEnabled", false, {
        db: ctx.appDb,
      });
      await setSetting(admin, "payments.pix.enabled", false, {
        db: ctx.appDb,
      });
      await setSetting(admin, "payments.card.enabled", false, {
        db: ctx.appDb,
      });

      const blockedReport = await evaluateStoreReadiness({
        db: ctx.appDb,
        probes: PASSING_PROBES,
        legalDocuments: APPROVED_DOCS,
      });
      const paymentBlocker = blockedReport.blockers.find(
        (b) => b.id === "payment_method_enabled",
      );
      expect(paymentBlocker?.ok).toBe(false);
      expect(blockedReport.ready).toBe(false);

      // Re-enabling payAtStore clears the payment blocker
      await setSetting(admin, "payment.payAtStoreEnabled", true, {
        db: ctx.appDb,
      });
      const okReport = await evaluateStoreReadiness({
        db: ctx.appDb,
        probes: PASSING_PROBES,
        legalDocuments: APPROVED_DOCS,
      });
      expect(
        okReport.blockers.find((b) => b.id === "payment_method_enabled")?.ok,
      ).toBe(true);
    });
  },
);
