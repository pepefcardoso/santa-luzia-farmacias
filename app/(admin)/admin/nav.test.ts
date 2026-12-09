import { describe, expect, it } from "vitest";
import { getCapabilities, type Actor } from "@/modules/identity/queries";
import { getAdminNavItems } from "./nav";

function makeStaff(
  role: "attendant" | "pharmacist" | "manager" | "admin",
): Actor {
  return {
    realm: "staff",
    id: `staff-${role}`,
    name: role,
    email: `${role}@example.test`,
    role,
    unitIds: [],
    isAdmin: role === "admin",
  };
}

describe("F1-07 AC-1: admin navigation visibility by role", () => {
  it("shows attendant only allowed items (no catalog, team, or audit)", () => {
    const items = getAdminNavItems(getCapabilities(makeStaff("attendant")));
    const ids = items.map((i) => i.id);
    expect(ids).toEqual(["home", "orders", "deliveries", "stock", "account"]);
    const ordersItem = items.find((i) => i.id === "orders");
    expect(ordersItem).toMatchObject({
      href: "/admin/pedidos",
      implemented: true,
    });
    const deliveriesItem = items.find((i) => i.id === "deliveries");
    expect(deliveriesItem).toMatchObject({
      href: "/admin/entregas",
      implemented: true,
    });
  });

  it("shows pharmacist catalog in addition to orders/stock, but no team or audit", () => {
    const ids = getAdminNavItems(getCapabilities(makeStaff("pharmacist"))).map(
      (i) => i.id,
    );
    expect(ids).toEqual([
      "home",
      "orders",
      "deliveries",
      "stock",
      "catalog",
      "account",
    ]);
  });

  it("shows manager customers, settings and audit, but not privacy or team", () => {
    const ids = getAdminNavItems(getCapabilities(makeStaff("manager"))).map(
      (i) => i.id,
    );
    expect(ids).toEqual([
      "home",
      "orders",
      "deliveries",
      "payment-pendencies",
      "stock",
      "catalog",
      "customers",
      "settings",
      "audit",
      "account",
    ]);
  });

  it("shows admin all items including customers, privacy, settings, team and audit", () => {
    const ids = getAdminNavItems(getCapabilities(makeStaff("admin"))).map(
      (i) => i.id,
    );
    expect(ids).toEqual([
      "home",
      "orders",
      "deliveries",
      "payment-pendencies",
      "stock",
      "catalog",
      "customers",
      "privacy",
      "settings",
      "team",
      "audit",
      "jobs",
      "account",
    ]);
  });
});
