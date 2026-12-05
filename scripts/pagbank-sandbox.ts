/**
 * Manual PagBank Sandbox verification script (F3b-03 AC-6).
 *
 * Ignored by default in CI/unit/integration runs.
 * ONLY runs when ALL of the following are explicitly set:
 *   RUN_PAGBANK_SANDBOX=true
 *   PAGBANK_ENV=sandbox
 *   PAGBANK_BASE_URL=https://sandbox.api.pagseguro.com
 *   PAGBANK_TOKEN=<sandbox-token>
 *   PAGBANK_SANDBOX_TEST_TAX_ID=<11-digit synthetic sandbox CPF>
 *   NEXT_PUBLIC_APP_URL=https://<your-sandbox-tunnel-or-staging-url>
 *
 * NEVER runs against production (`PAGBANK_ENV=production` or non-sandbox host).
 * NEVER prints `PAGBANK_TOKEN` or customer PII.
 */
import { parsePagBankEnv } from "@/modules/payments/env";
import { PagBankPaymentProvider } from "@/modules/payments/providers/pagbank";

async function main(): Promise<void> {
  if (process.env.RUN_PAGBANK_SANDBOX !== "true") {
    console.log(
      "Skipping PagBank sandbox smoke test (set RUN_PAGBANK_SANDBOX=true to execute manually).",
    );
    return;
  }

  const env = parsePagBankEnv(process.env);
  if (env.PAGBANK_ENV !== "sandbox") {
    throw new Error(
      "Refusing to run manual sandbox script when PAGBANK_ENV !== 'sandbox'.",
    );
  }

  const sandboxTaxId = process.env.PAGBANK_SANDBOX_TEST_TAX_ID?.replace(
    /\D/g,
    "",
  );
  if (!sandboxTaxId || (sandboxTaxId.length !== 11 && sandboxTaxId.length !== 14)) {
    throw new Error(
      "Set PAGBANK_SANDBOX_TEST_TAX_ID (synthetic 11-digit CPF or 14-digit CNPJ for sandbox testing only).",
    );
  }

  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ?? "https://staging.example.test";
  const provider = new PagBankPaymentProvider({
    baseUrl: env.PAGBANK_BASE_URL,
    token: env.PAGBANK_TOKEN,
    appUrl,
    resolvePayer: () => ({
      name: "Cliente Sandbox Santa Luzia",
      email: "sandbox.test@example.test",
      tax_id: sandboxTaxId,
    }),
  });

  const runId = Date.now().toString(36);
  const idempotencyKey = `order:00000000-0000-4000-8000-000000000000:pix:sbx_${runId}`;
  const expiresAt = new Date(Date.now() + 30 * 60_000);

  console.log("[pagbank-sandbox] Creating Pix order in sandbox...");
  const created = await provider.createPix({
    orderId: "00000000-0000-4000-8000-000000000000",
    orderNumber: `SBX-${runId}`,
    amountCents: 100, // R$ 1,00
    idempotencyKey,
    expiresAt,
  });

  console.log("[pagbank-sandbox] Created:", {
    providerRef: created.providerRef,
    status: created.status,
    amountCents: created.amountCents,
    pixExpiresAt: created.pixExpiresAt.toISOString(),
    pixEmvLength: created.pixEmv.length,
  });

  console.log("[pagbank-sandbox] Querying order via getPayment...");
  const snapshot = await provider.getPayment(created.providerRef);
  console.log("[pagbank-sandbox] Snapshot:", {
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
  console.error("[pagbank-sandbox] Failed with code:", code);
  process.exitCode = 1;
});
