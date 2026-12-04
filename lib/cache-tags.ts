import "server-only";
import { revalidateTag, updateTag } from "next/cache";

export type CacheTagListener = (tags: readonly string[]) => void;

let tagListener: CacheTagListener | null = null;

/**
 * Registers a test observer for cache tag invalidations (F2-07 AC-14).
 */
export function setCacheTagListenerForTests(
  listener: CacheTagListener | null,
): void {
  tagListener = listener;
}

/**
 * Invalidates Next 16 cache tags safely across Server Actions (`updateTag`) and
 * non-action contexts such as Route Handlers, scripts, or background jobs
 * (`revalidateTag(tag, { expire: 0 })`), without throwing outside Next runtime.
 */
export function invalidateTags(tags: readonly string[]): void {
  const uniqueTags = Array.from(new Set(tags.filter((t) => t.length > 0)));
  if (uniqueTags.length === 0) {
    return;
  }

  tagListener?.(uniqueTags);

  for (const tag of uniqueTags) {
    try {
      updateTag(tag);
    } catch {
      try {
        revalidateTag(tag, { expire: 0 });
      } catch {
        // Outside Next.js request context (e.g., Vitest, CLI scripts, worker)
      }
    }
  }
}
