import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  availableDeliverySlotsInputSchema,
  quoteDeliveryInputSchema,
} from "@/modules/fulfillment/dto";
import { quoteCartInputSchema } from "@/modules/orders/dto";
import {
  confirmPublicPrivacyRequestSchema,
  publicPrivacyRequestSchema,
} from "@/modules/privacy/dto";

const rootDir = path.resolve(import.meta.dirname, "..", "..");

const PUBLIC_ACTION_FILES = [
  "app/(loja)/checkout/actions.ts",
  "app/(loja)/pagar/actions.ts",
  "app/(loja)/pedido/[publicId]/actions.ts",
  "app/(site)/privacidade/solicitacao/actions.ts",
] as const;

describe("WS1: Public Server Actions rate limiting and strict Zod schemas", () => {
  it("WS1: every exported public action applies rate limiting (withPublicAction rateLimit or consume)", () => {
    for (const relPath of PUBLIC_ACTION_FILES) {
      const source = readFileSync(path.join(rootDir, relPath), "utf8");
      const exports = Array.from(
        source.matchAll(
          /export const (\w+)\s*=\s*withPublicAction\(/g,
        ),
      );
      expect(exports.length).toBeGreaterThan(0);

      for (let i = 0; i < exports.length; i++) {
        const match = exports[i]!;
        const start = match.index!;
        const end =
          i + 1 < exports.length ? exports[i + 1]!.index! : source.length;
        const block = source.slice(start, end);
        const hasRateLimit =
          /\brateLimit\s*:/.test(block) || /\bconsume\s*\(/.test(block);
        expect(
          hasRateLimit,
          `${relPath} -> ${match[1]} must enforce rate limiting`,
        ).toBe(true);
      }
    }
  });

  it("WS1: public Zod input schemas reject unexpected extra properties (.strict())", () => {
    expect(
      publicPrivacyRequestSchema.safeParse({
        email: "cliente@example.test",
        type: "export",
        extraField: "injected",
      }).success,
    ).toBe(false);

    expect(
      confirmPublicPrivacyRequestSchema.safeParse({
        token: "valid_token_placeholder",
        extraField: "injected",
      }).success,
    ).toBe(false);

    expect(
      quoteCartInputSchema.safeParse({
        unitSlug: "morrotes",
        items: [],
        extraField: "injected",
      }).success,
    ).toBe(false);

    const parsedQuote = quoteDeliveryInputSchema.parse({
      unitId: "00000000-0000-4000-8000-000000000001",
      cep: "88704-000",
      number: "100",
      extraField: "injected",
    });
    expect("extraField" in parsedQuote).toBe(false);

    expect(
      availableDeliverySlotsInputSchema.safeParse({
        unitId: "00000000-0000-4000-8000-000000000001",
        extraField: "injected",
      }).success,
    ).toBe(false);
  });
});
