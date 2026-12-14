/**
 * Next.js instrumentation entry point (F3-00, ADR-012).
 * Reads `process.env.NEXT_RUNTIME` directly (standard Next.js pattern) so Turbopack
 * statically tree-shakes Node-only imports out of the Edge instrumentation bundle.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const [
    { getEnv, isLocalE2eBootBypass, validateProductionBootEnv },
    { startJobs },
    { warmActiveCardCspSnapshot },
  ] = await Promise.all([
    import("@/lib/env"),
    import("@/app/_composition/jobs"),
    import("@/app/_composition/payments-csp"),
  ]);

  const env = getEnv();
  const isBuildPhase = env.NEXT_PHASE === "phase-production-build";
  const isLocalE2e = isLocalE2eBootBypass(env);

  // WS1: Fail fast on production server boot if required secrets, HTTPS URL, or SMTP vars are missing.
  if (env.NODE_ENV === "production" && !isBuildPhase && !isLocalE2e) {
    validateProductionBootEnv();
  }

  try {
    await warmActiveCardCspSnapshot();
  } catch {
    // Fail-closed: DB errors during boot must not crash application startup.
  }

  if (!env.WORKER_ENABLED || env.NODE_ENV === "test") {
    return;
  }

  startJobs(env);
}
