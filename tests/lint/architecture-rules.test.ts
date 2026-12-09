import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 });

const rootDir = resolve(__dirname, "../..");
const fixtureA = resolve(rootDir, "modules/_lint_a");
const fixtureB = resolve(rootDir, "modules/_lint_b");
const fixtureInt = resolve(rootDir, "modules/integrations/_lint_trier");
const fixturePayProv = resolve(rootDir, "modules/payments/providers/_lint_gw");
const fixturePagBank = resolve(
  rootDir,
  "modules/payments/providers/_lint_pagbank",
);
const fixtureCielo = resolve(
  rootDir,
  "modules/payments/providers/_lint_cielo",
);

let eslint: ESLint;

async function lintSnippet(code: string, relativePath: string) {
  const [result] = await eslint.lintText(code, {
    filePath: resolve(rootDir, relativePath),
  });
  return result?.messages ?? [];
}

describe("F0-02 AC-2: architectural & safety lint rules", () => {
  beforeAll(() => {
    eslint = new ESLint({ cwd: rootDir });

    mkdirSync(fixtureA, { recursive: true });
    mkdirSync(fixtureB, { recursive: true });
    mkdirSync(fixtureInt, { recursive: true });
    mkdirSync(fixturePayProv, { recursive: true });
    mkdirSync(fixturePagBank, { recursive: true });
    mkdirSync(fixtureCielo, { recursive: true });

    writeFileSync(resolve(fixtureA, "schema.ts"), "export const aTable = {};\n");
    writeFileSync(resolve(fixtureA, "commands.ts"), "export const runA = () => 1;\n");
    writeFileSync(resolve(fixtureA, "events.ts"), "export const eventA = 'a';\n");
    writeFileSync(resolve(fixtureB, "commands.ts"), "export const runB = () => 2;\n");
    writeFileSync(resolve(fixtureInt, "dto.ts"), "export type TrierDto = { id: string };\n");
    writeFileSync(resolve(fixturePayProv, "dto.ts"), "export type GatewayDto = { id: string };\n");
    writeFileSync(resolve(fixturePagBank, "dto.ts"), "export type PagBankOrderDto = { id: string };\n");
    writeFileSync(resolve(fixtureCielo, "dto.ts"), "export type CieloChargeDto = { id: string };\n");
  }, 15_000);

  afterAll(() => {
    rmSync(fixtureA, { recursive: true, force: true });
    rmSync(fixtureB, { recursive: true, force: true });
    rmSync(fixtureInt, { recursive: true, force: true });
    rmSync(fixturePayProv, { recursive: true, force: true });
    rmSync(fixturePagBank, { recursive: true, force: true });
    rmSync(fixtureCielo, { recursive: true, force: true });
  });

  it("forbids process.env outside lib/env.ts", async () => {
    const messages = await lintSnippet(
      "export const x = process.env.NODE_ENV;\n",
      "lib/some-util.ts",
    );
    expect(messages.some((m) => m.ruleId === "no-restricted-properties")).toBe(true);
  }, 15_000);

  it("allows process.env inside lib/env.ts", async () => {
    const messages = await lintSnippet(
      "export const x = process.env.NODE_ENV;\n",
      "lib/env.ts",
    );
    expect(messages.some((m) => m.ruleId === "no-restricted-properties")).toBe(false);
  });

  it("forbids explicit any", async () => {
    const messages = await lintSnippet(
      "export const bad = (x: any) => x;\n",
      "lib/some-util.ts",
    );
    expect(messages.some((m) => m.ruleId === "@typescript-eslint/no-explicit-any")).toBe(true);
  });

  it("forbids dangerouslySetInnerHTML", async () => {
    const messages = await lintSnippet(
      'export function Bad() { return <div dangerouslySetInnerHTML={{ __html: "x" }} />; }\n',
      "app/bad.tsx",
    );
    expect(messages.some((m) => m.ruleId === "react/no-danger")).toBe(true);
  });

  it("forbids importing another module's schema.ts", async () => {
    const messages = await lintSnippet(
      'import { aTable } from "@/modules/_lint_a/schema";\nexport const x = aTable;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(messages.some((m) => m.ruleId === "boundaries/dependencies")).toBe(true);
  });

  it("forbids app/ from importing module schema.ts or events.ts", async () => {
    const schemaMsgs = await lintSnippet(
      'import { aTable } from "@/modules/_lint_a/schema";\nexport const x = aTable;\n',
      "app/bad-page.tsx",
    );
    expect(schemaMsgs.some((m) => m.ruleId === "boundaries/dependencies")).toBe(true);

    const eventsMsgs = await lintSnippet(
      'import { eventA } from "@/modules/_lint_a/events";\nexport const x = eventA;\n',
      "app/bad-page.tsx",
    );
    expect(eventsMsgs.some((m) => m.ruleId === "boundaries/dependencies")).toBe(true);
  });

  it("allows app/ to import module commands.ts", async () => {
    const messages = await lintSnippet(
      'import { runA } from "@/modules/_lint_a/commands";\nexport const x = runA;\n',
      "app/good-page.tsx",
    );
    expect(messages.some((m) => m.ruleId === "boundaries/dependencies")).toBe(false);
  });

  it("forbids lib/ from importing modules/", async () => {
    const messages = await lintSnippet(
      'import { runA } from "@/modules/_lint_a/commands";\nexport const x = runA;\n',
      "lib/bad-lib.ts",
    );
    expect(messages.some((m) => m.ruleId === "boundaries/dependencies")).toBe(true);
  });

  it("forbids importing integration or payment provider DTOs outside their boundary", async () => {
    const trierMsgs = await lintSnippet(
      'import type { TrierDto } from "@/modules/integrations/_lint_trier/dto";\nexport type X = TrierDto;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      trierMsgs.some(
        (m) =>
          m.ruleId === "no-restricted-imports" ||
          m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);

    const payMsgs = await lintSnippet(
      'import type { GatewayDto } from "@/modules/payments/providers/_lint_gw/dto";\nexport type Y = GatewayDto;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      payMsgs.some(
        (m) =>
          m.ruleId === "no-restricted-imports" ||
          m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);
  });

  it("F1-00 AC-2: allows module schema.ts to import another module's schema.ts and lib/db/schema", async () => {
    const crossSchemaMsgs = await lintSnippet(
      'import { aTable } from "@/modules/_lint_a/schema";\nimport { auditLog } from "@/lib/db/schema";\nexport const bTable = { aTable, auditLog };\n',
      "modules/_lint_b/schema.ts",
    );
    expect(
      crossSchemaMsgs.some((m) => m.ruleId === "boundaries/dependencies"),
    ).toBe(false);
  });

  it("F1-00 AC-2: still forbids module commands.ts from importing another module's schema.ts", async () => {
    const messages = await lintSnippet(
      'import { aTable } from "@/modules/_lint_a/schema";\nexport const x = aTable;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(messages.some((m) => m.ruleId === "boundaries/dependencies")).toBe(
      true,
    );
  });

  it("F1-00 AC-4: forbids importing an encapsulated library outside its owner module", async () => {
    const { createEslintConfig } = await import("../../eslint.config.mjs");
    const customEslint = new ESLint({
      cwd: rootDir,
      overrideConfigFile: true,
      overrideConfig: createEslintConfig([
        { pkg: "fake-encapsulated-sdk", ownerGlobs: ["modules/_lint_a/**"] },
      ]),
    });

    const [outsideResult] = await customEslint.lintText(
      'import { sdk } from "fake-encapsulated-sdk";\nexport const x = sdk;\n',
      { filePath: resolve(rootDir, "modules/_lint_b/commands.ts") },
    );
    expect(
      (outsideResult?.messages ?? []).some(
        (m) => m.ruleId === "no-restricted-imports",
      ),
    ).toBe(true);

    const [subpathOutsideResult] = await customEslint.lintText(
      'import { helper } from "fake-encapsulated-sdk/sub";\nexport const x = helper;\n',
      { filePath: resolve(rootDir, "app/bad-page.tsx") },
    );
    expect(
      (subpathOutsideResult?.messages ?? []).some(
        (m) => m.ruleId === "no-restricted-imports",
      ),
    ).toBe(true);

    const [insideResult] = await customEslint.lintText(
      'import { sdk } from "fake-encapsulated-sdk";\nexport const x = sdk;\n',
      { filePath: resolve(rootDir, "modules/_lint_a/commands.ts") },
    );
    expect(
      (insideResult?.messages ?? []).some(
        (m) => m.ruleId === "no-restricted-imports",
      ),
    ).toBe(false);
  }, 15_000);

  it("F1-02: restricts nodemailer imports to modules/notifications/**", async () => {
    const outsideMsgs = await lintSnippet(
      'import nodemailer from "nodemailer";\nexport const x = nodemailer;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      outsideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const insideMsgs = await lintSnippet(
      'import nodemailer from "nodemailer";\nexport const x = nodemailer;\n',
      "modules/notifications/transport.ts",
    );
    expect(
      insideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(false);
  });

  it("F1-03 AC-8: restricts better-auth imports to modules/identity/**", async () => {
    const outsideMsgs = await lintSnippet(
      'import { betterAuth } from "better-auth";\nexport const x = betterAuth;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      outsideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const subpathOutsideMsgs = await lintSnippet(
      'import { drizzleAdapter } from "better-auth/adapters/drizzle";\nexport const x = drizzleAdapter;\n',
      "app/bad-auth.ts",
    );
    expect(
      subpathOutsideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const insideMsgs = await lintSnippet(
      'import { betterAuth } from "better-auth";\nexport const x = betterAuth;\n',
      "modules/identity/customer-auth.ts",
    );
    expect(
      insideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(false);
  });

  it("F2-03 AC-9: restricts sharp imports to modules/catalog/**", async () => {
    const outsideMsgs = await lintSnippet(
      'import sharp from "sharp";\nexport const x = sharp;\n',
      "app/bad-image.ts",
    );
    expect(
      outsideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const otherModuleMsgs = await lintSnippet(
      'import sharp from "sharp";\nexport const x = sharp;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      otherModuleMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const insideMsgs = await lintSnippet(
      'import sharp from "sharp";\nexport const x = sharp;\n',
      "modules/catalog/media.ts",
    );
    expect(
      insideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(false);
  });

  it("F2-06: restricts csv-parse imports to modules/catalog/**", async () => {
    const outsideMsgs = await lintSnippet(
      'import { parse } from "csv-parse/sync";\nexport const x = parse;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      outsideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const insideMsgs = await lintSnippet(
      'import { parse } from "csv-parse/sync";\nexport const x = parse;\n',
      "modules/catalog/import-parser.ts",
    );
    expect(
      insideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(false);
  });

  it("F3a-08: restricts web-push imports to modules/notifications/**", async () => {
    const outsideMsgs = await lintSnippet(
      'import { sendNotification } from "web-push";\nexport const x = sendNotification;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      outsideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const appOutsideMsgs = await lintSnippet(
      'import { sendNotification } from "web-push";\nexport const x = sendNotification;\n',
      "app/bad-push.ts",
    );
    expect(
      appOutsideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const insideMsgs = await lintSnippet(
      'import { sendNotification } from "web-push";\nexport const x = sendNotification;\n',
      "modules/notifications/push.ts",
    );
    expect(
      insideMsgs.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(false);
  });

  it("F3b-01 AC-9: forbids importing PagBank/Cielo provider DTOs outside modules/payments/providers/** (including modules/payments/commands.ts), while allowing providers/registry and providers/index", async () => {
    const pagbankInPaymentsCmd = await lintSnippet(
      'import type { PagBankOrderDto } from "@/modules/payments/providers/_lint_pagbank/dto";\nexport type X = PagBankOrderDto;\n',
      "modules/payments/commands.ts",
    );
    expect(
      pagbankInPaymentsCmd.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const cieloRelativeInPaymentsCmd = await lintSnippet(
      'import type { CieloChargeDto } from "./providers/_lint_cielo/dto";\nexport type Y = CieloChargeDto;\n',
      "modules/payments/commands.ts",
    );
    expect(
      cieloRelativeInPaymentsCmd.some(
        (m) => m.ruleId === "no-restricted-imports",
      ),
    ).toBe(true);

    const pagbankInOtherModule = await lintSnippet(
      'import type { PagBankOrderDto } from "@/modules/payments/providers/_lint_pagbank/dto";\nexport type Z = PagBankOrderDto;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      pagbankInOtherModule.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const realPagBankDtoOutside = await lintSnippet(
      'import type { PagBankOrderResponseDto } from "@/modules/payments/providers/pagbank/dto";\nexport type W = PagBankOrderResponseDto;\n',
      "modules/payments/commands.ts",
    );
    expect(
      realPagBankDtoOutside.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const realCieloDtoOutside = await lintSnippet(
      'import type { CieloSaleResponseDto } from "@/modules/payments/providers/cielo/dto";\nexport type C = CieloSaleResponseDto;\n',
      "modules/payments/commands.ts",
    );
    expect(
      realCieloDtoOutside.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const registryInPaymentsCmd = await lintSnippet(
      'import { resolveProviderForMethod } from "./providers/registry";\nexport const fn = resolveProviderForMethod;\n',
      "modules/payments/commands.ts",
    );
    expect(
      registryInPaymentsCmd.some(
        (m) =>
          m.ruleId === "no-restricted-imports" ||
          m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(false);

    const indexInPaymentsCmd = await lintSnippet(
      'import { resolveProviderForMethod } from "@/modules/payments/providers/index";\nexport const fn = resolveProviderForMethod;\n',
      "modules/payments/commands.ts",
    );
    expect(
      indexInPaymentsCmd.some(
        (m) =>
          m.ruleId === "no-restricted-imports" ||
          m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(false);
  });

  it("forbids modules outside modules/fulfillment from importing fulfillment internals (F3d-01)", async () => {
    const schemaMsgs = await lintSnippet(
      'import { deliveryFeeBand } from "@/modules/fulfillment/schema";\nexport const x = deliveryFeeBand;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(schemaMsgs.some((m) => m.ruleId === "boundaries/dependencies")).toBe(
      true,
    );

    const pricingMsgs = await lintSnippet(
      'import { feeForDistance } from "@/modules/fulfillment/pricing";\nexport const x = feeForDistance;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(pricingMsgs.some((m) => m.ruleId === "boundaries/dependencies")).toBe(
      true,
    );

    const slotsMsgs = await lintSnippet(
      'import { generateSlots } from "@/modules/fulfillment/slots";\nexport const x = generateSlots;\n',
      "app/bad-delivery.tsx",
    );
    expect(slotsMsgs.some((m) => m.ruleId === "boundaries/dependencies")).toBe(
      true,
    );
  });

  it("F3d-02: forbids importing fulfillment provider internals outside modules/fulfillment/providers/**, while allowing providers/index and providers/registry inside modules/fulfillment", async () => {
    const orsInQuote = await lintSnippet(
      'import { OpenRouteServiceProvider } from "./providers/ors";\nexport const x = OpenRouteServiceProvider;\n',
      "modules/fulfillment/quote.ts",
    );
    expect(
      orsInQuote.some((m) => m.ruleId === "no-restricted-imports"),
    ).toBe(true);

    const viaCepInOtherModule = await lintSnippet(
      'import { ViaCepProvider } from "@/modules/fulfillment/providers/viacep";\nexport const x = ViaCepProvider;\n',
      "modules/_lint_b/commands.ts",
    );
    expect(
      viaCepInOtherModule.some(
        (m) =>
          m.ruleId === "no-restricted-imports" ||
          m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);

    const brasilApiInApp = await lintSnippet(
      'import { BrasilApiCepProvider } from "@/modules/fulfillment/providers/brasilapi";\nexport const x = BrasilApiCepProvider;\n',
      "app/bad-delivery.tsx",
    );
    expect(
      brasilApiInApp.some(
        (m) =>
          m.ruleId === "no-restricted-imports" ||
          m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);

    const indexInQuote = await lintSnippet(
      'import { resolveDistanceProviders } from "./providers/index";\nexport const fn = resolveDistanceProviders;\n',
      "modules/fulfillment/quote.ts",
    );
    expect(
      indexInQuote.some(
        (m) =>
          m.ruleId === "no-restricted-imports" ||
          m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(false);
  });

  it("F3d-03: enforces orders <-> fulfillment communication strictly via public commands/queries/dto API", async () => {
    const ordersImportBookingInternal = await lintSnippet(
      'import { reserveDeliverySlot } from "@/modules/fulfillment/booking";\nexport const fn = reserveDeliverySlot;\n',
      "modules/orders/commands.ts",
    );
    expect(
      ordersImportBookingInternal.some(
        (m) => m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);

    const ordersImportSlotLockInternal = await lintSnippet(
      'import { deriveSlotLockKeys } from "@/modules/fulfillment/slot-lock";\nexport const fn = deriveSlotLockKeys;\n',
      "modules/orders/commands.ts",
    );
    expect(
      ordersImportSlotLockInternal.some(
        (m) => m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);

    const ordersImportPublicCommands = await lintSnippet(
      'import { reserveDeliverySlot } from "@/modules/fulfillment/commands";\nexport const fn = reserveDeliverySlot;\n',
      "modules/orders/commands.ts",
    );
    expect(
      ordersImportPublicCommands.some(
        (m) => m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(false);

    const fulfillmentImportOrdersSchemaOutsideSchema = await lintSnippet(
      'import { order } from "@/modules/orders/schema";\nexport const o = order;\n',
      "modules/fulfillment/booking.ts",
    );
    expect(
      fulfillmentImportOrdersSchemaOutsideSchema.some(
        (m) => m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);
  });

  it("F3d-04: enforces admin deliveries UI and orders only access fulfillment via public API", async () => {
    const appImportFulfillmentSlots = await lintSnippet(
      'import { buildDeliverySlotScheduleView } from "@/modules/fulfillment/slots";\nexport const fn = buildDeliverySlotScheduleView;\n',
      "app/(admin)/admin/entregas/page.tsx",
    );
    expect(
      appImportFulfillmentSlots.some(
        (m) => m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(true);

    const appImportFulfillmentPublicQuery = await lintSnippet(
      'import { getDeliverySlotSchedule } from "@/modules/fulfillment/queries";\nexport const fn = getDeliverySlotSchedule;\n',
      "app/(admin)/admin/entregas/page.tsx",
    );
    expect(
      appImportFulfillmentPublicQuery.some(
        (m) => m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(false);

    const ordersImportReschedulePublic = await lintSnippet(
      'import { rescheduleDeliverySlotBooking } from "@/modules/fulfillment/commands";\nexport const fn = rescheduleDeliverySlotBooking;\n',
      "modules/orders/commands.ts",
    );
    expect(
      ordersImportReschedulePublic.some(
        (m) => m.ruleId === "boundaries/dependencies",
      ),
    ).toBe(false);
  });
});
