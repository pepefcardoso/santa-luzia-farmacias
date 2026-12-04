import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(__dirname, "../..");

const MODULE_IMPORT_REGEX =
  /(?:from\s+["']|import\s*\(\s*["'])(?:@\/modules\/([^/"']+)\/schema|\.\.\/([^/"']+)\/schema)(?:\.ts)?["']/g;

export function extractModuleSchemaDependencies(source: string): string[] {
  const deps = new Set<string>();
  for (const match of source.matchAll(MODULE_IMPORT_REGEX)) {
    const target = match[1] ?? match[2];
    if (target) {
      deps.add(target);
    }
  }
  return Array.from(deps);
}

export function buildSchemaGraph(modulesDir: string): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  if (!existsSync(modulesDir)) {
    return graph;
  }

  const entries = readdirSync(modulesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const schemaPath = join(modulesDir, entry.name, "schema.ts");
    if (!existsSync(schemaPath)) {
      continue;
    }
    const content = readFileSync(schemaPath, "utf8");
    const deps = extractModuleSchemaDependencies(content).filter(
      (dep) => dep !== entry.name,
    );
    graph.set(entry.name, deps);
  }

  return graph;
}

export function findSchemaCycle(graph: Map<string, string[]>): string[] | null {
  const state = new Map<string, "visiting" | "visited">();
  const stack: string[] = [];

  function dfs(node: string): string[] | null {
    state.set(node, "visiting");
    stack.push(node);

    for (const neighbor of graph.get(node) ?? []) {
      const neighborState = state.get(neighbor);
      if (neighborState === "visiting") {
        const cycleStart = stack.indexOf(neighbor);
        return [...stack.slice(cycleStart), neighbor];
      }
      if (!neighborState && graph.has(neighbor)) {
        const cycle = dfs(neighbor);
        if (cycle) {
          return cycle;
        }
      }
    }

    stack.pop();
    state.set(node, "visited");
    return null;
  }

  for (const node of graph.keys()) {
    if (!state.has(node)) {
      const cycle = dfs(node);
      if (cycle) {
        return cycle;
      }
    }
  }

  return null;
}

describe("F1-00 AC-3: module schema dependency graph", () => {
  it("has no cycles in the repository modules/*/schema.ts", () => {
    const graph = buildSchemaGraph(resolve(rootDir, "modules"));
    expect(findSchemaCycle(graph)).toBeNull();
  });

  it("passes on an acyclic fixture graph", () => {
    const tempDir = join(tmpdir(), `sl-schema-acyclic-${Date.now()}`);
    try {
      mkdirSync(join(tempDir, "catalog"), { recursive: true });
      mkdirSync(join(tempDir, "inventory"), { recursive: true });
      mkdirSync(join(tempDir, "orders"), { recursive: true });

      writeFileSync(join(tempDir, "catalog/schema.ts"), "export const product = {};\n");
      writeFileSync(
        join(tempDir, "inventory/schema.ts"),
        'import { product } from "@/modules/catalog/schema";\nexport const stock = { product };\n',
      );
      writeFileSync(
        join(tempDir, "orders/schema.ts"),
        'import { product } from "../catalog/schema";\nexport const order = { product };\n',
      );

      const graph = buildSchemaGraph(tempDir);
      expect(findSchemaCycle(graph)).toBeNull();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("fails on a cyclic fixture graph", () => {
    const tempDir = join(tmpdir(), `sl-schema-cyclic-${Date.now()}`);
    try {
      mkdirSync(join(tempDir, "alpha"), { recursive: true });
      mkdirSync(join(tempDir, "beta"), { recursive: true });

      writeFileSync(
        join(tempDir, "alpha/schema.ts"),
        'import { betaTable } from "@/modules/beta/schema";\nexport const alphaTable = { betaTable };\n',
      );
      writeFileSync(
        join(tempDir, "beta/schema.ts"),
        'import { alphaTable } from "../alpha/schema";\nexport const betaTable = { alphaTable };\n',
      );

      const graph = buildSchemaGraph(tempDir);
      const cycle = findSchemaCycle(graph);
      expect(cycle).not.toBeNull();
      expect(cycle).toContain("alpha");
      expect(cycle).toContain("beta");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
