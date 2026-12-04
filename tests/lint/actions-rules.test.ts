import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 });

const rootDir = resolve(__dirname, "../..");
const appDir = resolve(rootDir, "app");

const PRIVILEGED_COMMANDS = [
  "createBootstrapAdminInvitation",
  "createStaffInvitation",
  "revokeStaffInvitation",
  "deactivateStaffUser",
  "revokeStaffSessions",
] as const;

function findActionFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findActionFiles(full));
    } else if (entry.isFile() && entry.name === "actions.ts") {
      results.push(full);
    }
  }
  return results;
}

/**
 * Validates that every exported runtime symbol in an `actions.ts` file is created
 * exclusively via `withStaffAction`, `withCustomerAction`, or `withPublicAction` (F1-05 AC-7).
 */
export function findUnwrappedActionExports(source: string): string[] {
  const violations: string[] = [];

  // Raw exported function declarations (async or sync) are never allowed
  for (const match of source.matchAll(
    /export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/g,
  )) {
    violations.push(match[1] ?? "anonymous");
  }

  // Every `export const name = ...` must call one of the official wrappers
  for (const match of source.matchAll(
    /export\s+const\s+([A-Za-z0-9_$]+)\s*=\s*([^\n;]+)/g,
  )) {
    const name = match[1] ?? "unknown";
    const rhs = (match[2] ?? "").trim();
    if (!/^(withStaffAction|withCustomerAction|withPublicAction)\s*\(/.test(rhs)) {
      violations.push(name);
    }
  }

  return violations;
}

describe("F1-04 AC-11 & F1-05 AC-7: Server Actions boundary & wrapper enforcement", () => {
  it("F1-04 AC-11: bootstrap command never appears in app/**/actions.ts, and privileged commands only appear behind withStaffAction", () => {
    const actionFiles = findActionFiles(appDir);
    expect(actionFiles.length).toBeGreaterThan(0);

    for (const file of actionFiles) {
      const content = readFileSync(file, "utf8");
      // Bootstrap CLI command must NEVER be imported in app/
      expect(content).not.toContain("createBootstrapAdminInvitation");

      const usesPrivileged = PRIVILEGED_COMMANDS.filter(
        (cmd) => cmd !== "createBootstrapAdminInvitation",
      ).some((cmd) => content.includes(cmd));

      if (usesPrivileged) {
        expect(content).toContain('withStaffAction(\n  "staff.manage"');
        expect(content).not.toContain("withPublicAction(");
      }
    }
  });

  it("F1-05 AC-7: every exported action in app/**/actions.ts uses withStaffAction, withCustomerAction, or withPublicAction", () => {
    const actionFiles = findActionFiles(appDir);
    expect(actionFiles.length).toBeGreaterThan(0);

    for (const file of actionFiles) {
      const content = readFileSync(file, "utf8");
      expect(findUnwrappedActionExports(content)).toEqual([]);
    }
  });

  it("F1-05 AC-7: rejects a raw exported action fixture", () => {
    const rawFixture = `
      "use server";
      export async function rawAction(data: FormData) {
        return data;
      }
      export const rawArrow = async () => ({ ok: true });
    `;
    const violations = findUnwrappedActionExports(rawFixture);
    expect(violations).toContain("rawAction");
    expect(violations).toContain("rawArrow");
  });

  it("F1-05: ESLint forbids reading session cookies or importing better-auth in app/**/actions.ts", async () => {
    const eslint = new ESLint({ cwd: rootDir });

    const [cookieRes] = await eslint.lintText(
      '"use server";\nimport { cookies } from "next/headers";\nexport const x = cookies;\n',
      { filePath: resolve(rootDir, "app/(admin)/admin/actions.ts") },
    );
    expect(
      (cookieRes?.messages ?? []).some(
        (m) => m.ruleId === "no-restricted-imports",
      ),
    ).toBe(true);

    const [baRes] = await eslint.lintText(
      '"use server";\nimport { betterAuth } from "better-auth";\nexport const x = betterAuth;\n',
      { filePath: resolve(rootDir, "app/(conta)/conta/actions.ts") },
    );
    expect(
      (baRes?.messages ?? []).some(
        (m) => m.ruleId === "no-restricted-imports",
      ),
    ).toBe(true);
  }, 15_000);
});
