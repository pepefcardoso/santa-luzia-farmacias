/**
 * Lightweight latest-only async generation guard (FIX-D).
 * Ensures stale responses from superseded or unmounted async operations
 * never overwrite newer state.
 */
export interface LatestOnlyGuard {
  begin(): number;
  isCurrent(id: number): boolean;
  invalidate(): void;
}

export function createLatestOnlyGuard(): LatestOnlyGuard {
  let currentId = 0;

  return {
    begin(): number {
      currentId += 1;
      return currentId;
    },
    isCurrent(id: number): boolean {
      return id === currentId;
    },
    invalidate(): void {
      currentId += 1;
    },
  };
}
