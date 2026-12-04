/**
 * Next.js instrumentation entry point (F3-00, ADR-012).
 * Reads `process.env.NEXT_RUNTIME` directly (standard Next.js pattern) so Turbopack
 * statically tree-shakes Node-only imports out of the Edge instrumentation bundle.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const [{ getEnv }, { startJobs }] = await Promise.all([
    import("@/lib/env"),
    import("@/app/_composition/jobs"),
  ]);

  const env = getEnv();
  if (!env.WORKER_ENABLED || env.NODE_ENV === "test") {
    return;
  }

  startJobs(env);
}
