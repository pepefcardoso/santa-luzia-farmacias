import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { systemClock, type Clock } from "@/lib/time";
import {
  paymentStatusSchema,
  type PaymentEventMinimalPayload,
  type PaymentStatus,
} from "../../dto";
import type {
  CreateCardChargeInput,
  CreateCardChargeResult,
  CreatePixInput,
  CreatePixResult,
  PaymentProvider,
  PaymentProviderCapabilities,
  ProviderPaymentSnapshot,
  ProviderRefundInput,
  ProviderRefundResult,
  WebhookHeaders,
} from "../../provider";

export const FAKE_WEBHOOK_SIGNATURE_HEADER = "x-fake-payment-signature";

export type FakeCardOutcome =
  | "approve"
  | "decline"
  | "in_review"
  | "requires_3ds";

export class FakeCardTokenReusedError extends Error {
  readonly code = "TokenReused" as const;

  constructor() {
    super("Token de cartão já utilizado em outra cobrança.");
    this.name = "FakeCardTokenReusedError";
  }
}

function hashCardToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function inferOutcomeFromToken(token: string): FakeCardOutcome {
  const lower = token.toLowerCase();
  if (lower.startsWith("tok_fake_decline")) return "decline";
  if (lower.startsWith("tok_fake_review")) return "in_review";
  if (lower.startsWith("tok_fake_3ds")) return "requires_3ds";
  return "approve";
}

/**
 * External-like wire DTO kept strictly inside `modules/payments/providers/fake/` (AC-9).
 */
const fakeWebhookWireSchema = z.object({
  id: z.string().trim().min(1).max(160),
  payment_ref: z.string().trim().min(1).max(160),
  event_status: paymentStatusSchema,
  amount_cents: z.number().int().nonnegative(),
  currency: z.string().trim().min(3).max(8).default("BRL"),
  occurred_at: z.iso.datetime(),
  // Optional E2E-only flag (only honored after HMAC verification on fake provider; never persisted)
  simulate_provider_state: z.boolean().optional(),
  // Optional noisy/untrusted fields that MUST be dropped on parseWebhook (AC-10)
  extra_ignored: z.unknown().optional(),
});

interface FakeStoredPayment {
  providerRef: string;
  orderId: string;
  idempotencyKey: string;
  status: PaymentStatus;
  amountCents: number;
  currency: string;
  pixEmv: string;
  pixExpiresAt: Date;
  paidAt: Date | null;
  failureCode: string | null;
  refundedCents: number;
}

function getHeaderValue(
  headers: WebhookHeaders,
  name: string,
): string | null {
  const lower = name.toLowerCase();
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(lower);
  }
  const record = headers as Readonly<
    Record<string, string | string[] | undefined>
  >;
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return v[0] ?? null;
      return v ?? null;
    }
  }
  return null;
}

export interface FakePaymentProviderOptions {
  webhookSecret?: string;
  clock?: Clock;
}

export interface SignedWebhookEnvelope {
  rawBody: string;
  headers: Record<string, string>;
  eventId: string;
}

/**
 * Controllable fake payment provider for Pix & webhook contract/integration tests (F3b-01).
 * Never allowed in production (`NODE_ENV === "production"`).
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = "fake" as const;
  readonly capabilities: PaymentProviderCapabilities = Object.freeze({
    pix: true,
    creditCard: true,
    maxInstallments: 12,
    supportsPartialRefund: true,
  });

  private readonly webhookSecret: string;
  private readonly clock: Clock;
  private readonly paymentsByRef = new Map<string, FakeStoredPayment>();
  private readonly refByIdempotencyKey = new Map<string, string>();
  private readonly keyByTokenHash = new Map<string, string>();
  private readonly refundsByKey = new Map<string, ProviderRefundResult>();
  private readonly tokenOutcomes = new Map<string, FakeCardOutcome>();
  private nextCardOutcome: FakeCardOutcome | null = null;
  private seq = 0;

  constructor(options?: FakePaymentProviderOptions) {
    this.webhookSecret =
      options?.webhookSecret ??
      "dev-fake-payment-webhook-secret-do-not-use-in-prod";
    this.clock = options?.clock ?? systemClock;
  }

  async createPix(input: CreatePixInput): Promise<CreatePixResult> {
    const existingRef = this.refByIdempotencyKey.get(input.idempotencyKey);
    if (existingRef) {
      const existing = this.paymentsByRef.get(existingRef)!;
      return {
        providerRef: existing.providerRef,
        status: existing.status,
        pixEmv: existing.pixEmv,
        pixExpiresAt: existing.pixExpiresAt,
        amountCents: existing.amountCents,
      };
    }

    this.seq += 1;
    const providerRef = `fake_pix_${randomBytes(6).toString("hex")}_${String(this.seq).padStart(6, "0")}`;
    const pixEmv = `00020126580014BR.GOV.BCB.PIX0136${providerRef}5204000053039865406${(
      input.amountCents / 100
    ).toFixed(2)}5802BR5918SANTA LUZIA FARMAC6007TUBARAO62070503***6304FAKE`;

    const stored: FakeStoredPayment = {
      providerRef,
      orderId: input.orderId,
      idempotencyKey: input.idempotencyKey,
      status: "PENDING",
      amountCents: input.amountCents,
      currency: "BRL",
      pixEmv,
      pixExpiresAt: input.expiresAt,
      paidAt: null,
      failureCode: null,
      refundedCents: 0,
    };

    this.paymentsByRef.set(providerRef, stored);
    this.refByIdempotencyKey.set(input.idempotencyKey, providerRef);

    return {
      providerRef: stored.providerRef,
      status: stored.status,
      pixEmv: stored.pixEmv,
      pixExpiresAt: stored.pixExpiresAt,
      amountCents: stored.amountCents,
    };
  }

  async createCardCharge(
    input: CreateCardChargeInput,
  ): Promise<CreateCardChargeResult> {
    const existingRef = this.refByIdempotencyKey.get(input.idempotencyKey);
    if (existingRef) {
      const existing = this.paymentsByRef.get(existingRef)!;
      return {
        providerRef: existing.providerRef,
        status: existing.status,
        amountCents: existing.amountCents,
        failureCode: existing.failureCode,
      };
    }

    const tokenHash = hashCardToken(input.cardToken);
    const existingKeyForToken = this.keyByTokenHash.get(tokenHash);
    if (existingKeyForToken && existingKeyForToken !== input.idempotencyKey) {
      throw new FakeCardTokenReusedError();
    }

    const outcome =
      this.tokenOutcomes.get(tokenHash) ??
      this.nextCardOutcome ??
      inferOutcomeFromToken(input.cardToken);
    this.nextCardOutcome = null;

    let status: PaymentStatus;
    let failureCode: string | null = null;
    let paidAt: Date | null = null;

    if (outcome === "approve") {
      status = "PAID";
      paidAt = this.clock.now();
    } else if (outcome === "in_review") {
      status = "IN_REVIEW";
    } else if (outcome === "requires_3ds") {
      status = "FAILED";
      failureCode = "authentication_required";
    } else {
      status = "FAILED";
      failureCode = "card_declined";
    }

    this.seq += 1;
    const providerRef = `fake_card_${randomBytes(6).toString("hex")}_${String(this.seq).padStart(6, "0")}`;
    const now = this.clock.now();

    const stored: FakeStoredPayment = {
      providerRef,
      orderId: input.orderId,
      idempotencyKey: input.idempotencyKey,
      status,
      amountCents: input.amountCents,
      currency: "BRL",
      pixEmv: "",
      pixExpiresAt: now,
      paidAt,
      failureCode,
      refundedCents: 0,
    };

    this.paymentsByRef.set(providerRef, stored);
    this.refByIdempotencyKey.set(input.idempotencyKey, providerRef);
    this.keyByTokenHash.set(tokenHash, input.idempotencyKey);

    return {
      providerRef: stored.providerRef,
      status: stored.status,
      amountCents: stored.amountCents,
      failureCode: stored.failureCode,
    };
  }

  /** Programmatically overrides the next card charge outcome (for tests). */
  setNextCardOutcome(outcome: FakeCardOutcome | null): void {
    this.nextCardOutcome = outcome;
  }

  /** Programmatically binds a specific card token to an outcome (for tests). */
  configureCardTokenOutcome(token: string, outcome: FakeCardOutcome): void {
    this.tokenOutcomes.set(hashCardToken(token), outcome);
  }

  async getPayment(providerRef: string): Promise<ProviderPaymentSnapshot> {
    const stored = this.paymentsByRef.get(providerRef);
    if (!stored) {
      throw new Error(`Fake payment not found: ${providerRef}`);
    }
    return {
      providerRef: stored.providerRef,
      status: stored.status,
      amountCents: stored.amountCents,
      currency: stored.currency,
      paidAt: stored.paidAt,
      failureCode: stored.failureCode,
    };
  }

  async refund(input: ProviderRefundInput): Promise<ProviderRefundResult> {
    const existing = this.refundsByKey.get(input.idempotencyKey);
    if (existing) return existing;

    const stored = this.paymentsByRef.get(input.providerRef);
    if (!stored) {
      throw new Error(`Fake payment not found: ${input.providerRef}`);
    }
    if (stored.status !== "PAID" && stored.status !== "PARTIALLY_REFUNDED") {
      throw new Error(`Fake payment ${input.providerRef} cannot be refunded in status ${stored.status}`);
    }
    if (
      input.amountCents <= 0 ||
      stored.refundedCents + input.amountCents > stored.amountCents
    ) {
      throw new Error("Invalid refund amount.");
    }

    stored.refundedCents += input.amountCents;
    stored.status =
      stored.refundedCents >= stored.amountCents
        ? "REFUNDED"
        : "PARTIALLY_REFUNDED";

    this.seq += 1;
    const result: ProviderRefundResult = {
      providerRefundRef: `fake_ref_${String(this.seq).padStart(6, "0")}`,
      status: "done",
      amountCents: input.amountCents,
    };
    this.refundsByKey.set(input.idempotencyKey, result);
    return result;
  }

  signWebhookPayload(rawBody: string): string {
    return createHmac("sha256", this.webhookSecret)
      .update(rawBody, "utf8")
      .digest("hex");
  }

  verifyWebhook(rawBody: string, headers: WebhookHeaders): boolean {
    const provided = getHeaderValue(headers, FAKE_WEBHOOK_SIGNATURE_HEADER);
    if (!provided || !/^[0-9a-f]{64}$/i.test(provided)) {
      return false;
    }
    const expected = this.signWebhookPayload(rawBody);
    const a = Buffer.from(provided.toLowerCase(), "hex");
    const b = Buffer.from(expected, "hex");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  parseWebhook(rawBody: string): PaymentEventMinimalPayload {
    const json: unknown = JSON.parse(rawBody);
    const parsed = fakeWebhookWireSchema.parse(json);

    // Cross-process E2E simulator: when explicitly opted in on a signed fake webhook,
    // update the fake provider's in-memory state so `getPayment()` reflects the simulated outcome.
    if (parsed.simulate_provider_state) {
      const existing = this.paymentsByRef.get(parsed.payment_ref);
      if (existing) {
        existing.status = parsed.event_status;
        existing.amountCents = parsed.amount_cents;
        existing.paidAt =
          parsed.event_status === "PAID"
            ? new Date(parsed.occurred_at)
            : existing.paidAt;
      } else {
        this.paymentsByRef.set(parsed.payment_ref, {
          providerRef: parsed.payment_ref,
          orderId: "e2e-simulated",
          idempotencyKey: `e2e:${parsed.payment_ref}`,
          status: parsed.event_status,
          amountCents: parsed.amount_cents,
          currency: parsed.currency,
          pixEmv: "",
          pixExpiresAt: new Date(parsed.occurred_at),
          paidAt:
            parsed.event_status === "PAID"
              ? new Date(parsed.occurred_at)
              : null,
          failureCode: null,
          refundedCents: 0,
        });
      }
    }

    // Return ONLY the minimal domain fields (AC-10)
    return {
      eventId: parsed.id,
      providerRef: parsed.payment_ref,
      status: parsed.event_status,
      amountCents: parsed.amount_cents,
      currency: parsed.currency,
      occurredAt: parsed.occurred_at,
    };
  }

  // --- Controllable test helpers ---

  setPaymentState(
    providerRef: string,
    patch: {
      status?: PaymentStatus;
      amountCents?: number;
      paidAt?: Date | null;
      failureCode?: string | null;
    },
  ): void {
    const stored = this.paymentsByRef.get(providerRef);
    if (!stored) {
      throw new Error(`Fake payment not found: ${providerRef}`);
    }
    if (patch.status !== undefined) stored.status = patch.status;
    if (patch.amountCents !== undefined) stored.amountCents = patch.amountCents;
    if (patch.paidAt !== undefined) stored.paidAt = patch.paidAt;
    if (patch.failureCode !== undefined) stored.failureCode = patch.failureCode;
  }

  simulatePaid(
    providerRef: string,
    options?: { amountCents?: number; paidAt?: Date },
  ): void {
    this.setPaymentState(providerRef, {
      status: "PAID",
      amountCents: options?.amountCents,
      paidAt: options?.paidAt ?? this.clock.now(),
      failureCode: null,
    });
  }

  simulateExpired(providerRef: string): void {
    this.setPaymentState(providerRef, { status: "EXPIRED" });
  }

  simulateFailed(providerRef: string, failureCode = "pix_rejected"): void {
    this.setPaymentState(providerRef, {
      status: "FAILED",
      failureCode,
    });
  }

  buildSignedWebhook(params: {
    eventId?: string;
    providerRef: string;
    status: PaymentStatus;
    amountCents?: number;
    currency?: string;
    occurredAt?: Date;
    extraIgnored?: Record<string, unknown>;
  }): SignedWebhookEnvelope {
    const stored = this.paymentsByRef.get(params.providerRef);
    const eventId =
      params.eventId ??
      `evt_fake_${++this.seq}_${params.status.toLowerCase()}`;
    const wire = {
      id: eventId,
      payment_ref: params.providerRef,
      event_status: params.status,
      amount_cents: params.amountCents ?? stored?.amountCents ?? 0,
      currency: params.currency ?? stored?.currency ?? "BRL",
      occurred_at: (params.occurredAt ?? this.clock.now()).toISOString(),
      ...(params.extraIgnored ? { extra_ignored: params.extraIgnored } : {}),
    };
    const rawBody = JSON.stringify(wire);
    const signature = this.signWebhookPayload(rawBody);
    return {
      eventId,
      rawBody,
      headers: {
        "content-type": "application/json",
        [FAKE_WEBHOOK_SIGNATURE_HEADER]: signature,
      },
    };
  }

  reset(): void {
    this.paymentsByRef.clear();
    this.refByIdempotencyKey.clear();
    this.keyByTokenHash.clear();
    this.refundsByKey.clear();
    this.tokenOutcomes.clear();
    this.nextCardOutcome = null;
    this.seq = 0;
  }
}
