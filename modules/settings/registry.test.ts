import { describe, expect, it } from "vitest";
import {
  authorize,
  getCapabilities,
  type Actor,
} from "@/modules/identity/queries";
import { isErr, isOk } from "@/lib/result";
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

  it("registers all 9 delivery.* settings with catalog defaults, scopes, and validation bounds (F3d-01)", () => {
    const expectedDeliveryKeys = [
      "delivery.enabled",
      "delivery.allowedIbgeCodes",
      "delivery.maxDistanceM",
      "delivery.freeAboveCents",
      "delivery.minFeeCents",
      "delivery.leadTimeMinutes",
      "delivery.cutoffMinutes",
      "delivery.distanceProvider",
      "delivery.approxMarginM",
    ] as const;

    for (const key of expectedDeliveryKeys) {
      expect(isSettingKey(key)).toBe(true);
    }

    expect(SETTINGS_REGISTRY["delivery.enabled"].defaultValue).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.enabled"].scope).toBe("unit");
    expect(SETTINGS_REGISTRY["delivery.allowedIbgeCodes"].defaultValue).toEqual(["4218707"]);
    expect(SETTINGS_REGISTRY["delivery.allowedIbgeCodes"].scope).toBe("global");
    expect(SETTINGS_REGISTRY["delivery.allowedIbgeCodes"].action).toBe("settings.legal_manage");
    expect(SETTINGS_REGISTRY["delivery.maxDistanceM"].defaultValue).toBe(0);
    expect(SETTINGS_REGISTRY["delivery.minFeeCents"].defaultValue).toBe(0);
    expect(SETTINGS_REGISTRY["delivery.freeAboveCents"].defaultValue).toBeNull();
    expect(SETTINGS_REGISTRY["delivery.leadTimeMinutes"].defaultValue).toBe(90);
    expect(SETTINGS_REGISTRY["delivery.cutoffMinutes"].defaultValue).toBe(30);
    expect(SETTINGS_REGISTRY["delivery.distanceProvider"].defaultValue).toBe("ors");
    expect(SETTINGS_REGISTRY["delivery.distanceProvider"].action).toBe("settings.legal_manage");
    expect(SETTINGS_REGISTRY["delivery.approxMarginM"].defaultValue).toBe(500);

    // Schema bounds checks
    expect(SETTINGS_REGISTRY["delivery.allowedIbgeCodes"].schema.safeParse(["123"]).success).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.allowedIbgeCodes"].schema.safeParse([]).success).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.maxDistanceM"].schema.safeParse(-1).success).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.maxDistanceM"].schema.safeParse(12.5).success).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.minFeeCents"].schema.safeParse(-10).success).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.freeAboveCents"].schema.safeParse(null).success).toBe(true);
    expect(SETTINGS_REGISTRY["delivery.freeAboveCents"].schema.safeParse(-1).success).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.distanceProvider"].schema.safeParse("invalid").success).toBe(false);
  });

  it("WS3: enforces V1 cut defaults (pix, card, delivery false; confirmation alert 30 / escalation 60 business min)", () => {
    expect(SETTINGS_REGISTRY["payments.pix.enabled"].defaultValue).toBe(false);
    expect(SETTINGS_REGISTRY["payments.card.enabled"].defaultValue).toBe(false);
    expect(SETTINGS_REGISTRY["delivery.enabled"].defaultValue).toBe(false);
    expect(SETTINGS_REGISTRY["orders.confirmationAlertMinutes"].defaultValue).toBe(30);
    expect(SETTINGS_REGISTRY["orders.confirmationSlaMinutes"].defaultValue).toBe(60);
    expect(SETTINGS_REGISTRY["orders.confirmSlaMinutes"].defaultValue).toBe(60);
  });

  it("FX3: validates privacy.cpfRetentionDays bounds (1-3650 int), metadata, and settings.legal_manage RBAC", () => {
    const def = SETTINGS_REGISTRY["privacy.cpfRetentionDays"];
    expect(def.defaultValue).toBe(30);
    expect(def.scope).toBe("global");
    expect(def.action).toBe("settings.legal_manage");
    expect(def.pii).toBe(false);
    expect(def.sensitive).toBe(false);

    // Valid bounds
    expect(def.schema.safeParse(1).success).toBe(true);
    expect(def.schema.safeParse(30).success).toBe(true);
    expect(def.schema.safeParse(3650).success).toBe(true);

    // Invalid bounds / types
    expect(def.schema.safeParse(0).success).toBe(false);
    expect(def.schema.safeParse(-1).success).toBe(false);
    expect(def.schema.safeParse(3651).success).toBe(false);
    expect(def.schema.safeParse(30.5).success).toBe(false);
    expect(def.schema.safeParse("30").success).toBe(false);

    // RBAC: admin allowed; non-legal roles denied
    expect(isOk(authorize(ADMIN_ACTOR, def.action))).toBe(true);
    for (const role of ["manager", "attendant", "pharmacist"] as const) {
      const nonLegalActor: Actor = {
        realm: "staff",
        id: `${role}-test`,
        name: role,
        email: `${role}@example.test`,
        role,
        unitIds: ["unit-1"],
        isAdmin: false,
      };
      expect(isErr(authorize(nonLegalActor, def.action))).toBe(true);
    }
  });

  it("FX4: removes duplicate legacy payment.pixEnabled and payment.cardEnabled while keeping payment.payAtStoreEnabled", () => {
    expect(isSettingKey("payment.pixEnabled")).toBe(false);
    expect(isSettingKey("payment.cardEnabled")).toBe(false);
    expect(isSettingKey("payment.payAtStoreEnabled")).toBe(true);
    expect(SETTINGS_REGISTRY["payment.payAtStoreEnabled"].defaultValue).toBe(true);
    expect(SETTINGS_REGISTRY["payment.payAtStoreEnabled"].action).toBe(
      "settings.payment_manage",
    );
  });

  it("FX5: store.indexingEnabled defaults to false, is global, boolean-only, and guarded by settings.legal_manage", () => {
    const def = SETTINGS_REGISTRY["store.indexingEnabled"];
    expect(def.defaultValue).toBe(false);
    expect(def.scope).toBe("global");
    expect(def.action).toBe("settings.legal_manage");
    expect(def.schema.safeParse(true).success).toBe(true);
    expect(def.schema.safeParse("true").success).toBe(false);
  });
});
