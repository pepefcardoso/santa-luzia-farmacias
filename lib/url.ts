import "server-only";
import { getEnv } from "@/lib/env";

export function getBaseUrl(): string {
  return getEnv().NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
}

export interface BuildAppUrlOptions {
  baseUrl?: string;
  searchParams?: Record<string, string>;
}

/**
 * Builds an absolute URL rooted at `NEXT_PUBLIC_APP_URL` (F1-02).
 * Rejects protocol-relative, backslash, scheme, or cross-origin paths to prevent open redirects.
 */
export function buildAppUrl(
  path: string,
  options?: BuildAppUrlOptions,
): string {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    path.includes("://") ||
    /[\r\n]/.test(path)
  ) {
    throw new Error(
      `Invalid relative app path "${path}". Paths must start with a single "/".`,
    );
  }

  const base = options?.baseUrl ?? getEnv().NEXT_PUBLIC_APP_URL;
  const baseParsed = new URL(base);
  const url = new URL(path, baseParsed);

  if (url.origin !== baseParsed.origin) {
    throw new Error(
      `Resolved URL origin "${url.origin}" does not match app origin "${baseParsed.origin}".`,
    );
  }

  if (options?.searchParams) {
    for (const [key, value] of Object.entries(options.searchParams)) {
      url.searchParams.set(key, value);
    }
  }

  return url.toString();
}
