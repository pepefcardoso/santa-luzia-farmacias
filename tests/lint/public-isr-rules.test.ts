import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT_DIR = resolve(import.meta.dirname, "../..");
const PUBLIC_GROUPS = ["app/(loja)", "app/(site)"];
const ALLOWED_HEADERS_FILES = new Set([
  "app/(loja)/busca/page.tsx",
  // F3c-04: /pagar/[publicId] is already force-dynamic and reads x-nonce for self-hosted SOP <Script nonce>
  "app/(loja)/pagar/[publicId]/page.tsx",
]);

const NEXT_HEADERS_IMPORT = /from\s+["']next\/headers["']/;
const DYNAMIC_CALLS = /\b(?:cookies|headers)\s*\(/;

function walk(dir: string): string[] {
  const files: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return files;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      files.push(...walk(full));
    } else if (
      (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
      !entry.endsWith(".test.ts")
    ) {
      files.push(full);
    }
  }
  return files;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\r\n]*/g, "");
}

describe("F2-07 AC-12: public pages in app/(loja) and app/(site) never call cookies()/headers() (except /busca)", () => {
  it("F2-07 AC-12: enforces ISR purity across app/(loja) and app/(site)", () => {
    const violations: string[] = [];

    for (const group of PUBLIC_GROUPS) {
      for (const file of walk(join(ROOT_DIR, group))) {
        const rel = relative(ROOT_DIR, file).replace(/\\/g, "/");
        if (ALLOWED_HEADERS_FILES.has(rel)) {
          continue;
        }
        const source = stripComments(readFileSync(file, "utf8"));
        if (NEXT_HEADERS_IMPORT.test(source) || DYNAMIC_CALLS.test(source)) {
          violations.push(rel);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
