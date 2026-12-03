import { expect } from "vitest";
import { isErr, type Result } from "@/lib/result";
import type { Actor } from "@/modules/identity/queries";

/**
 * Reusable IDOR test harness (F1-05).
 * Executes `run(actor)` for each unauthorized actor (e.g. customer B accessing customer A's resource,
 * or staff from unit Y accessing unit X's resource) and asserts every call is denied.
 */
export async function expectForbidden<T, E extends { code: string }>(
  run: (actor: Actor) => Promise<Result<T, E>>,
  actors: readonly Actor[],
): Promise<void> {
  expect(actors.length).toBeGreaterThan(0);

  for (const actor of actors) {
    const result = await run(actor);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(["FORBIDDEN", "UNAUTHORIZED", "UNAUTHENTICATED"]).toContain(
        result.error.code,
      );
    }
  }
}
