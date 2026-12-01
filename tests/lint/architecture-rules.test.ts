import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const rootDir = resolve(__dirname, "../..");
const fixtureA = resolve(rootDir, "modules/_lint_a");
const fixtureB = resolve(rootDir, "modules/_lint_b");
const fixtureInt = resolve(rootDir, "modules/integrations/_lint_trier");
const fixturePayProv = resolve(rootDir, "modules/payments/providers/_lint_gw");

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

    writeFileSync(resolve(fixtureA, "schema.ts"), "export const aTable = {};\n");
    writeFileSync(resolve(fixtureA, "commands.ts"), "export const runA = () => 1;\n");
    writeFileSync(resolve(fixtureA, "events.ts"), "export const eventA = 'a';\n");
    writeFileSync(resolve(fixtureB, "commands.ts"), "export const runB = () => 2;\n");
    writeFileSync(resolve(fixtureInt, "dto.ts"), "export type TrierDto = { id: string };\n");
    writeFileSync(resolve(fixturePayProv, "dto.ts"), "export type GatewayDto = { id: string };\n");
  }, 15_000);

  afterAll(() => {
    rmSync(fixtureA, { recursive: true, force: true });
    rmSync(fixtureB, { recursive: true, force: true });
    rmSync(fixtureInt, { recursive: true, force: true });
    rmSync(fixturePayProv, { recursive: true, force: true });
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
});
