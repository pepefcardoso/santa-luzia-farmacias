import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".test.tsx")
    ) {
      results.push(full);
    }
  }
  return results;
}

describe("F3a-01: order `number` must never be used as a credential in public routes", () => {
  it("forbids importing or calling getOrderDetail in app/(site), app/(loja), and app/(conta)", () => {
    const publicDirs = [
      join(ROOT, "app", "(site)"),
      join(ROOT, "app", "(loja)"),
      join(ROOT, "app", "(conta)"),
    ];
    const violations: string[] = [];

    for (const dir of publicDirs) {
      for (const file of collectTsFiles(dir)) {
        const src = readFileSync(file, "utf8");
        if (/\bgetOrderDetail\b/.test(src)) {
          violations.push(file.slice(ROOT.length + 1));
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
