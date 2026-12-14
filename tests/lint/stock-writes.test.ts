import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT_DIR = resolve(import.meta.dirname, "../..");
const SCAN_ROOTS = ["app", "lib", "modules", "scripts"];
const ALLOWED_LEDGER_REL = "modules/inventory/ledger.ts";

const ORM_WRITE_PATTERN =
  /\.\s*(?:insert|update|delete)\s*\(\s*(?:stockLevel|stockMovement|stockReservation)\b/g;

const RAW_SQL_STOCK_PATTERN =
  /\bsql\s*`[^`]*\b(?:stock_level|stock_movement|stock_reservation)\b[^`]*`/g;

export function findStockWriteViolations(
  source: string,
  relPath: string,
): string[] {
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized === ALLOWED_LEDGER_REL) {
    return [];
  }

  const violations: string[] = [];
  ORM_WRITE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ORM_WRITE_PATTERN.exec(source)) !== null) {
    violations.push(`ORM write outside ledger: ${match[0].trim()}`);
  }

  RAW_SQL_STOCK_PATTERN.lastIndex = 0;
  while ((match = RAW_SQL_STOCK_PATTERN.exec(source)) !== null) {
    violations.push(`Raw SQL referencing stock table outside ledger`);
  }

  return violations;
}

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return results;
  }

  for (const entry of entries) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (
      (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
      !entry.endsWith(".test.ts") &&
      !entry.endsWith(".spec.ts")
    ) {
      results.push(full);
    }
  }
  return results;
}

describe("F2-04 AC-9: stock write single-gateway enforcement (AGENTS.md Invariant 4)", () => {
  it("F2-04 AC-9: rejects update(stockLevel) and raw SQL touching stock tables outside modules/inventory/ledger.ts (fixtures)", () => {
    expect(
      findStockWriteViolations(
        "await db.update(stockLevel).set({ onHand: 10 });",
        "modules/orders/commands.ts",
      ),
    ).not.toHaveLength(0);

    expect(
      findStockWriteViolations(
        "await db.insert(stockMovement).values({});",
        "app/(admin)/admin/produtos/actions.ts",
      ),
    ).not.toHaveLength(0);

    expect(
      findStockWriteViolations(
        "await db.execute(sql`UPDATE stock_level SET on_hand = 0`);",
        "modules/orders/commands.ts",
      ),
    ).not.toHaveLength(0);

    // Allowed inside modules/inventory/ledger.ts
    expect(
      findStockWriteViolations(
        "await exec.update(stockLevel).set({ onHand: 10 });",
        "modules/inventory/ledger.ts",
      ),
    ).toHaveLength(0);
  });

  it("F2-04 AC-9: zero stock table writes or raw stock SQL exist outside modules/inventory/ledger.ts", () => {
    const allViolations: string[] = [];

    for (const root of SCAN_ROOTS) {
      const files = walkSourceFiles(join(ROOT_DIR, root));
      for (const file of files) {
        const rel = relative(ROOT_DIR, file).replace(/\\/g, "/");
        const content = readFileSync(file, "utf8");
        const found = findStockWriteViolations(content, rel);
        for (const v of found) {
          allViolations.push(`${rel}: ${v}`);
        }
      }
    }

    expect(allViolations).toEqual([]);
  }, 60_000);
});
