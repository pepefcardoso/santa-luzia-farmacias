import { describe, expect, it } from "vitest";
import { getCapabilities, type Actor } from "@/modules/identity/queries";
import {
  getSettingDefinition,
  isSettingKey,
  SETTING_KEYS,
  SETTINGS_REGISTRY,
} from "./registry";

const FORBIDDEN_SECRET_PATTERNS = [
  /secret/i,
  /password/i,
  /token/i,
  /api[-_.]?key/i,
  /private[-_.]?key/i,
];

const ADMIN_ACTOR: Actor = {
  realm: "staff",
  id: "admin-test",
  name: "Admin",
  email: "admin@example.test",
  role: "admin",
  unitIds: [],
  isAdmin: true,
};

describe("F2-01 AC-1: settings registry completeness and safety", () => {
  const validActions = new Set<string>(getCapabilities(ADMIN_ACTOR));

  it("defines valid schema, default value, scope, and RBAC action for every key", () => {
    expect(SETTING_KEYS.length).toBeGreaterThan(0);

    for (const key of SETTING_KEYS) {
      const def = SETTINGS_REGISTRY[key];
      expect(def.key).toBe(key);
      expect(["global", "unit"]).toContain(def.scope);
      expect(validActions.has(def.action)).toBe(true);

      // Default value must satisfy the key's own Zod schema
      const parsedDefault = def.schema.safeParse(def.defaultValue);
      expect(
        parsedDefault.success,
        `Default for "${key}" failed its own schema`,
      ).toBe(true);
    }
  });

  it("never registers API secrets or credentials in app_setting", () => {
    for (const key of SETTING_KEYS) {
      for (const pattern of FORBIDDEN_SECRET_PATTERNS) {
        expect(pattern.test(key), `Key "${key}" looks like a secret`).toBe(
          false,
        );
      }
    }
  });

  it("rejects unknown keys", () => {
    expect(isSettingKey("unknown.nonexistent.key")).toBe(false);
    expect(getSettingDefinition("unknown.nonexistent.key")).toBeNull();
  });

  it("marks e-mail containing settings with pii: true (AC-9)", () => {
    expect(SETTINGS_REGISTRY["orders.notifyEmails"].pii).toBe(true);
    expect(SETTINGS_REGISTRY["store.legal.dpoEmail"].pii).toBe(true);
  });
});
