/**
 * Manual Cielo Sandbox verification script (F3b-04).
 *
 * Ignored by default in CI/unit/integration runs.
 * ONLY runs when ALL of the following are explicitly set:
 *   RUN_CIELO_SANDBOX=true
 *   CIELO_ENV=sandbox
 *   CIELO_MERCHANT_ID=<sandbox-merchant-id>
 *   CIELO_MERCHANT_KEY=<sandbox-merchant-key>
 *   CIELO_API_URL=https://apisandbox.cieloecommerce.cielo.com.br
 *   CIELO_QUERY_URL=https://apiquerysandbox.cieloecommerce.cielo.com.br
 *
 * NOTE: Cielo sandbox keeps Pix transactions in status `12` (Pending) — it does NOT
 * simulate Pix settlement. This script validates creation + query only; end-to-end
 * settlement is tested against the local mock HTTP server.
 *
 * NEVER runs against production (`CIELO_ENV=production` or non-sandbox host).
 * NEVER prints `CIELO_MERCHANT_KEY` or `CIELO_MERCHANT_ID`.
 */
import { parseCieloEnv } from "@/modules/payments/env";
import { CieloPaymentProvider } from "@/modules/payments/providers/cielo";

async function main(): Promise<void> {
  if (process.env.RUN_CIELO_SANDBOX !== "true") {
    console.log(
      "Skipping Cielo sandbox smoke test (set RUN_CIELO_SANDBOX=true to execute manually).",
    );
    return;
  }

  const env = parseCieloEnv(process.env);
  if (env.CIELO_ENV !== "sandbox") {
    throw new Error(
      "Refusing to run manual sandbox script when CIELO_ENV !== 'sandbox'.",
    );
  }

  const provider = new CieloPaymentProvider({
    apiUrl: env.CIELO_API_URL,
    queryUrl: env.CIELO_QUERY_URL,
    merchantId: env.CIELO_MERCHANT_ID,
    merchantKey: env.CIELO_MERCHANT_KEY,
    // Per Cielo docs, `Cielo2` is production-only; sandbox uses `Cielo`.
    pixProvider: "Cielo",
  });

  const runId = Date.now().toString(36);
  const idempotencyKey = `order:00000000-0000-4000-8000-000000000000:pix:sbx_${runId}`;
  const expiresAt = new Date(Date.now() + 30 * 60_000);

  console.log("[cielo-sandbox] Creating Pix sale in sandbox...");
  const created = await provider.createPix({
    orderId: "00000000-0000-4000-8000-000000000000",
    orderNumber: `SBX-${runId}`,
    amountCents: 100, // R$ 1,00
    idempotencyKey,
    expiresAt,
  });

  console.log("[cielo-sandbox] Created:", {
    providerRef: created.providerRef,
    status: created.status,
    amountCents: created.amountCents,
    pixExpiresAt: created.pixExpiresAt.toISOString(),
    pixEmvLength: created.pixEmv.length,
  });

  console.log("[cielo-sandbox] Querying sale via getPayment...");
  const snapshot = await provider.getPayment(created.providerRef);
  console.log("[cielo-sandbox] Snapshot:", {
    providerRef: snapshot.providerRef,
    status: snapshot.status,
    amountCents: snapshot.amountCents,
    currency: snapshot.currency,
  });
}

main().catch((err) => {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code)
      : "UNKNOWN";
  console.error("[cielo-sandbox] Failed with code:", code);
  process.exitCode = 1;
});
