import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isErr, isOk } from "@/lib/result";
import {
  ACTIONS,
  MATRIX,
  parsePermissionsMarkdown,
  PERMISSION_COLUMNS,
  ROW_LABEL_TO_ACTION,
  type Action,
} from "./permissions";
import {
  ANON_ACTOR,
  authorize,
  getCapabilities,
  type Actor,
} from "./policies";

const permissionsMdPath = resolve(
  __dirname,
  "../../docs/security/permissions.md",
);

function assertMatrixMatchesMarkdown(markdown: string): void {
  const parsedRows = parsePermissionsMarkdown(markdown);
  const seenActions = new Set<Action>();

  for (const row of parsedRows) {
    const mapped = ROW_LABEL_TO_ACTION[row.label];
    if (!mapped) {
      throw new Error(`Markdown row has no mapped Action: "${row.label}"`);
    }
    const actions: readonly Action[] = Array.isArray(mapped)
      ? mapped
      : [mapped];

    for (const action of actions) {
      seenActions.add(action);
      for (const col of PERMISSION_COLUMNS) {
        const cell = row.cells[col];
        // Qualified cell e.g. `U (checkout)` applies only to the matching sub-action
        const expected =
          cell.qualifier !== undefined
            ? action.includes(cell.qualifier)
              ? cell.level
              : "deny"
            : cell.level;
        const actual = MATRIX[action][col];
        if (actual !== expected) {
          throw new Error(
            `Mismatch at "${action}" (${row.label}) column "${col}": markdown="${expected}", code="${actual}"`,
          );
        }
      }
    }
  }

  for (const action of ACTIONS) {
    if (!seenActions.has(action)) {
      throw new Error(`Action "${action}" in MATRIX has no row in markdown`);
    }
  }
}

describe("F1-05: permissions matrix parity & authorization policies", () => {
  it("F1-05 AC-1: MATRIX matches docs/security/permissions.md cell by cell", () => {
    const markdown = readFileSync(permissionsMdPath, "utf8");
    expect(() => assertMatrixMatchesMarkdown(markdown)).not.toThrow();
  });

  it("F1-05 AC-1: fails when a single cell in markdown is modified", () => {
    const markdown = readFileSync(permissionsMdPath, "utf8");
    const tampered = markdown.replace(
      "| Gerenciar equipe (convites, papéis, unidades) | — | — | — | — | — | ✓ |",
      "| Gerenciar equipe (convites, papéis, unidades) | — | — | — | — | ✓ | ✓ |",
    );
    expect(tampered).not.toBe(markdown);
    expect(() => assertMatrixMatchesMarkdown(tampered)).toThrow(/staff\.manage/);
  });

  it("F1-05 AC-2: enforces unit scope (attendant allowed on unit A, denied on unit B; admin allowed on any)", () => {
    const unitA = "11111111-1111-1111-1111-111111111111";
    const unitB = "22222222-2222-2222-2222-222222222222";

    const attendantA: Actor = {
      realm: "staff",
      id: "staff-att-1",
      name: "Atendente A",
      email: "att@example.test",
      role: "attendant",
      unitIds: [unitA],
      isAdmin: false,
    };

    const admin: Actor = {
      realm: "staff",
      id: "staff-admin-1",
      name: "Admin",
      email: "admin@example.test",
      role: "admin",
      unitIds: [],
      isAdmin: true,
    };

    expect(isOk(authorize(attendantA, "stock.edit", { unitId: unitA }))).toBe(
      true,
    );
    expect(isErr(authorize(attendantA, "stock.edit", { unitId: unitB }))).toBe(
      true,
    );
    expect(isErr(authorize(attendantA, "stock.edit"))).toBe(true);
    expect(isOk(authorize(admin, "stock.edit", { unitId: unitB }))).toBe(true);
    expect(isOk(authorize(admin, "stock.edit"))).toBe(true);
  });

  it("F1-05: denies unknown actions, staff_pending_2fa, and cross-customer own resources", () => {
    const pendingStaff: Actor = {
      realm: "staff_pending_2fa",
      id: "staff-pending",
      name: "Pendente",
      email: "pending@example.test",
      role: "admin",
    };

    expect(isErr(authorize(pendingStaff, "catalog.view_public"))).toBe(true);
    expect(isErr(authorize(pendingStaff, "staff.manage"))).toBe(true);

    const customerA: Actor = {
      realm: "customer",
      id: "cust-a",
      name: "Cliente A",
      email: "a@example.test",
      emailVerified: true,
    };

    expect(
      isOk(authorize(customerA, "customer.orders_view", { ownerId: "cust-a" })),
    ).toBe(true);
    expect(
      isErr(
        authorize(customerA, "customer.orders_view", { ownerId: "cust-b" }),
      ),
    ).toBe(true);
    expect(
      isErr(authorize(customerA, "unknown.action" as Action)),
    ).toBe(true);
  });

  it("F1-05 AC-5: getCapabilities matches MATRIX for every role and returns empty for pending 2FA", () => {
    const actors: Array<{ col: (typeof PERMISSION_COLUMNS)[number]; actor: Actor }> = [
      { col: "anon", actor: ANON_ACTOR },
      {
        col: "customer",
        actor: {
          realm: "customer",
          id: "c1",
          name: "C",
          email: "c@example.test",
          emailVerified: true,
        },
      },
      {
        col: "attendant",
        actor: {
          realm: "staff",
          id: "s1",
          name: "S1",
          email: "s1@example.test",
          role: "attendant",
          unitIds: [],
          isAdmin: false,
        },
      },
      {
        col: "pharmacist",
        actor: {
          realm: "staff",
          id: "s2",
          name: "S2",
          email: "s2@example.test",
          role: "pharmacist",
          unitIds: [],
          isAdmin: false,
        },
      },
      {
        col: "manager",
        actor: {
          realm: "staff",
          id: "s3",
          name: "S3",
          email: "s3@example.test",
          role: "manager",
          unitIds: [],
          isAdmin: false,
        },
      },
      {
        col: "admin",
        actor: {
          realm: "staff",
          id: "s4",
          name: "S4",
          email: "s4@example.test",
          role: "admin",
          unitIds: [],
          isAdmin: true,
        },
      },
    ];

    for (const { col, actor } of actors) {
      const expected = ACTIONS.filter((a) => MATRIX[a][col] !== "deny");
      expect(getCapabilities(actor)).toEqual(expected);
    }

    expect(
      getCapabilities({
        realm: "staff_pending_2fa",
        id: "p1",
        name: "P",
        email: "p@example.test",
        role: "admin",
      }),
    ).toEqual([]);
  });

  it("F1-05 AC-10: Flags row splits into store_enabled (admin only) and checkout_enabled (manager own unit + admin)", () => {
    const unitA = "11111111-1111-1111-1111-111111111111";
    const unitB = "22222222-2222-2222-2222-222222222222";

    const managerA: Actor = {
      realm: "staff",
      id: "mgr-a",
      name: "Gerente A",
      email: "mgr@example.test",
      role: "manager",
      unitIds: [unitA],
      isAdmin: false,
    };

    const admin: Actor = {
      realm: "staff",
      id: "adm-1",
      name: "Admin",
      email: "adm@example.test",
      role: "admin",
      unitIds: [],
      isAdmin: true,
    };

    // Manager CANNOT toggle store.enabled even for their own unit
    expect(
      isErr(authorize(managerA, "settings.store_enabled", { unitId: unitA })),
    ).toBe(true);
    // Manager CAN toggle checkout.enabled for their own unit, NOT for unit B
    expect(
      isOk(authorize(managerA, "settings.checkout_enabled", { unitId: unitA })),
    ).toBe(true);
    expect(
      isErr(
        authorize(managerA, "settings.checkout_enabled", { unitId: unitB }),
      ),
    ).toBe(true);
    // Admin can toggle both
    expect(isOk(authorize(admin, "settings.store_enabled"))).toBe(true);
    expect(
      isOk(authorize(admin, "settings.checkout_enabled", { unitId: unitB })),
    ).toBe(true);
  });
});
