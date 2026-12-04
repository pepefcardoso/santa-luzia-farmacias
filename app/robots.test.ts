import { describe, expect, it } from "vitest";
import { metadata as adminMetadata } from "./(admin)/layout";
import { metadata as contaMetadata } from "./(conta)/layout";
import { metadata as lojaMetadata } from "./(loja)/layout";
import robots from "./robots";

describe("F0-05 AC-3: robots.txt and route group noindex metadata", () => {
  it("disallows private and operational routes in robots.txt", () => {
    const result = robots();
    const rules = Array.isArray(result.rules) ? result.rules[0] : result.rules;
    const disallow = Array.isArray(rules?.disallow)
      ? rules.disallow
      : rules?.disallow
        ? [rules.disallow]
        : [];

    for (const path of [
      "/admin",
      "/conta",
      "/checkout",
      "/pagar",
      "/pedido",
      "/acesso",
      "/api",
      "/go/",
      "/busca",
    ]) {
      expect(disallow).toContain(path);
    }
  });

  it("emits noindex on (loja), (conta), and (admin) layouts", () => {
    for (const meta of [lojaMetadata, contaMetadata, adminMetadata]) {
      expect(meta.robots).toEqual({ index: false, follow: false });
    }
  });
});
