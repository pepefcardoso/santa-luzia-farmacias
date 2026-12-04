"use client";

import { useSyncExternalStore } from "react";

const UNIT_COOKIE_NAME = "sl_unit";
const VALID_SLUGS = new Set(["km60", "morrotes"]);
const listeners = new Set<() => void>();

function readUnitCookie(): string {
  if (typeof document === "undefined") return "km60";
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${UNIT_COOKIE_NAME}=`));
  const val = match
    ? decodeURIComponent(match.slice(UNIT_COOKIE_NAME.length + 1))
    : "";
  return VALID_SLUGS.has(val) ? val : "km60";
}

function writeUnitCookie(slug: string): void {
  if (typeof document === "undefined" || !VALID_SLUGS.has(slug)) return;
  document.cookie = `${UNIT_COOKIE_NAME}=${encodeURIComponent(slug)}; path=/; max-age=${60 * 60 * 24 * 90}; SameSite=Lax`;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

/**
 * 100% client-side unit preference selector (F2-07 AC-12).
 * Never triggers server-side `cookies()`, preserving ISR on all public storefront routes.
 */
export function UnitSelectorClient() {
  const selected = useSyncExternalStore(
    subscribe,
    readUnitCookie,
    () => null,
  );

  function handleChange(nextSlug: string) {
    if (!VALID_SLUGS.has(nextSlug)) return;
    writeUnitCookie(nextSlug);
  }

  return (
    <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-muted">
      <span>Sua unidade:</span>
      <select
        aria-label="Selecionar unidade preferida"
        value={selected ?? "km60"}
        onChange={(e) => handleChange(e.target.value)}
        className="rounded-lg border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-ink"
      >
        <option value="km60">KM 60 (Rod. Norberto Brunato)</option>
        <option value="morrotes">Morrotes (Rua São João)</option>
      </select>
    </label>
  );
}
