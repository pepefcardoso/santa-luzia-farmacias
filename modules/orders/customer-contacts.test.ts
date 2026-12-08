import { describe, expect, it } from "vitest";
import {
  ANONYMIZED_CONTACT_EMAIL,
  buildContactDedupeKey,
  isAnonymizedContactEmail,
  normalizeContactEmail,
  normalizeContactPhone,
} from "./customer-contacts";

describe("F3a-07: contact email/phone normalization and deduplication", () => {
  it("normalizes contact emails by trimming and lowercasing", () => {
    expect(normalizeContactEmail("  Maria.Silva@Example.COM  ")).toBe(
      "maria.silva@example.com",
    );
  });

  it("normalizes Brazilian phone formats to identical digits-only keys", () => {
    expect(normalizeContactPhone("(48) 99999-1234")).toBe("48999991234");
    expect(normalizeContactPhone("48999991234")).toBe("48999991234");
    expect(normalizeContactPhone("+55 48 99999-1234")).toBe("48999991234");
    expect(normalizeContactPhone("554836221234")).toBe("4836221234");
  });

  it("deduplicates contacts preferring normalized email and falling back to phone", () => {
    expect(
      buildContactDedupeKey("  ANA@Test.BR ", "(48) 99999-1111"),
    ).toBe("email:ana@test.br");
    expect(
      buildContactDedupeKey("ana@test.br", "+55 48 99999-2222"),
    ).toBe("email:ana@test.br");
    expect(buildContactDedupeKey("", "(48) 99999-1111")).toBe(
      "phone:48999991111",
    );
    expect(buildContactDedupeKey(ANONYMIZED_CONTACT_EMAIL, "")).toBeNull();
  });

  it("detects anonymized contact emails", () => {
    expect(isAnonymizedContactEmail(ANONYMIZED_CONTACT_EMAIL)).toBe(true);
    expect(isAnonymizedContactEmail("deleted+abc123@invalid")).toBe(true);
    expect(isAnonymizedContactEmail("hmac:abcdef0123456789")).toBe(true);
    expect(isAnonymizedContactEmail("cliente@example.test")).toBe(false);
  });
});
