import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { authorize, type Actor } from "@/modules/identity/queries";
import type {
  ConsentDto,
  ConsentPurpose,
  PrivacyError,
  PrivacyRequestDto,
} from "./dto";
import { consent, privacyRequest } from "./schema";

export async function listCustomerConsents(
  actor: Actor,
  ownerId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<ConsentDto[], PrivacyError>> {
  const authz = authorize(actor, "privacy.request_submit", { ownerId });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(consent)
    .where(
      and(eq(consent.subjectType, "customer"), eq(consent.subjectRef, ownerId)),
    )
    .orderBy(desc(consent.createdAt));

  return ok(
    rows.map((r) => ({
      id: r.id,
      purpose: r.purpose as ConsentPurpose,
      granted: r.granted,
      documentVersion: r.documentVersion,
      createdAt: r.createdAt.toISOString(),
    })),
  );
}

export async function listCustomerPrivacyRequests(
  actor: Actor,
  ownerId: string,
  deps?: { db?: DbExecutor },
): Promise<Result<PrivacyRequestDto[], PrivacyError>> {
  const authz = authorize(actor, "privacy.request_submit", { ownerId });
  if (isErr(authz)) {
    return err({ code: "FORBIDDEN", message: authz.error.message });
  }

  const db = deps?.db ?? getDb();
  const rows = await db
    .select()
    .from(privacyRequest)
    .where(eq(privacyRequest.customerId, ownerId))
    .orderBy(desc(privacyRequest.requestedAt));

  return ok(
    rows.map((r) => ({
      id: r.id,
      type: r.type,
      status: r.status,
      requestedAt: r.requestedAt.toISOString(),
      processedAt: r.processedAt ? r.processedAt.toISOString() : null,
    })),
  );
}
