import { describe, expect, it } from "vitest";
import { pseudonymize } from "./pseudonym";

describe("lib/pseudonym", () => {
  it("produces a stable 32-char hex pseudonym normalized for case and whitespace", () => {
    const a = pseudonymize(
      "  Staff@Example.Test ",
      "secret-key-1",
      "staff-lockout",
    );
    const b = pseudonymize(
      "staff@example.test",
      "secret-key-1",
      "staff-lockout",
    );

    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });

  it("produces different outputs for different purposes", () => {
    const lockout = pseudonymize(
      "staff@example.test",
      "secret-key-1",
      "staff-lockout",
    );
    const audit = pseudonymize(
      "staff@example.test",
      "secret-key-1",
      "audit-email",
    );

    expect(lockout).not.toBe(audit);
  });

  it("produces different outputs for different secrets", () => {
    const s1 = pseudonymize("staff@example.test", "secret-key-1", "audit-email");
    const s2 = pseudonymize("staff@example.test", "secret-key-2", "audit-email");

    expect(s1).not.toBe(s2);
  });
});
