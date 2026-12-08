/**
 * Manual Cielo Credit Card Sandbox verification script (F3c-03 AC-5).
 *
 * Ignored by default in CI/unit/integration runs.
 * ONLY runs when ALL of the following are explicitly set:
 *   RUN_CIELO_SANDBOX=true
 *   CIELO_ENV=sandbox
 *   CIELO_MERCHANT_ID=<sandbox-merchant-id>
 *   CIELO_MERCHANT_KEY=<sandbox-merchant-key>
 *   CIELO_API_URL=https://apisandbox.cieloecommerce.cielo.com.br
 *   CIELO_QUERY_URL=https://apiquerysandbox.cieloecommerce.cielo.com.br
 *   CIELO_SANDBOX_PAYMENT_TOKEN=<ephemeral-sop-payment-token-from-browser>
 *
 * Test card numbers from Cielo's official documentation are NEVER stored in this repository;
 * generate an ephemeral `PaymentToken` via Cielo Sandbox Silent Order Post and pass it via
 * `CIELO_SANDBOX_PAYMENT_TOKEN` when running manually.
 *
 * NEVER runs against production (`CIELO_ENV=production` or non-sandbox host).
 * NEVER prints `CIELO_MERCHANT_KEY`, `CIELO_MERCHANT_ID`, or `CIELO_SANDBOX_PAYMENT_TOKEN`.
 */
import { parseCieloEnv } from "@/modules/payments/env";
import { CieloPaymentProvider } from "@/modules/payments/providers/cielo";

async function main(): Promise<void> {
  if (process.env.RUN_CIELO_SANDBOX !== "true") {
    console.log(
      "Skipping Cielo card sandbox smoke test (set RUN_CIELO_SANDBOX=true to execute manually).",
    );
    return;
  }

  const env = parseCieloEnv(process.env);
  if (env.CIELO_ENV !== "sandbox") {
    throw new Error(
      "Refusing to run manual sandbox script when CIELO_ENV !== 'sandbox'.",
    );
  }

  const paymentToken = process.env.CIELO_SANDBOX_PAYMENT_TOKEN?.trim();
  if (!paymentToken || paymentToken.length < 8) {
    throw new Error(
      "Set CIELO_SANDBOX_PAYMENT_TOKEN with an ephemeral Silent Order Post PaymentToken from Cielo Sandbox.",
    );
  }

  const provider = new CieloPaymentProvider({
    apiUrl: env.CIELO_API_URL,
    queryUrl: env.CIELO_QUERY_URL,
    merchantId: env.CIELO_MERCHANT_ID,
    merchantKey: env.CIELO_MERCHANT_KEY,
    pixProvider: "Cielo",
  });

  const runId = Date.now().toString(36);
  const idempotencyKey = `order:00000000-0000-4000-8000-000000000000:card:sbx_${runId}`;

  console.log("[cielo-card-sandbox] Creating credit card sale in sandbox...");
  const charge = await provider.createCardCharge({
    orderId: "00000000-0000-4000-8000-000000000000",
    orderNumber: `SBX-${runId}`,
    amountCents: 1000, // R$ 10,00
    installments: 1,
    cardToken: paymentToken,
    idempotencyKey,
    statementDescriptor: "SANTA LUZIA",
  });

  console.log("[cielo-card-sandbox] Created:", {
    providerRef: charge.providerRef,
    status: charge.status,
    amountCents: charge.amountCents,
    failureCode: charge.failureCode,
  });

  console.log("[cielo-card-sandbox] Querying sale via getPayment...");
  const snapshot = await provider.getPayment(charge.providerRef);
  console.log("[cielo-card-sandbox] Snapshot:", {
    providerRef: snapshot.providerRef,
    status: snapshot.status,
    amountCents: snapshot.amountCents,
    currency: snapshot.currency,
  });

  if (snapshot.status === "PAID") {
    console.log("[cielo-card-sandbox] Voiding test sale in sandbox...");
    const voided = await provider.refund({
      providerRef: charge.providerRef,
      amountCents: snapshot.amountCents,
      idempotencyKey: `refund:sbx_${runId}:1`,
      reason: "sandbox_smoke_cleanup",
    });
    console.log("[cielo-card-sandbox] Voided:", {
      providerRefundRef: voided.providerRefundRef,
      status: voided.status,
      amountCents: voided.amountCents,
    });
  }
}

main().catch((err) => {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code)
      : "UNKNOWN";
  console.error("[cielo-card-sandbox] Failed with code:", code);
  process.exitCode = 1;
});
