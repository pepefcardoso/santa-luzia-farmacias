import { notFound, redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { listPaymentPendencies } from "@/modules/payments/queries";
import { AdminShell } from "../../AdminShell";
import { PaymentPendenciesClient } from "./PaymentPendenciesClient";

export const dynamic = "force-dynamic";

export default async function AdminPaymentPendenciesPage({
  searchParams,
}: {
  searchParams: Promise<{ unitId?: string }>;
}) {
  const { unitId: queryUnitId } = await searchParams;

  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fpagamentos%2Fpendencias");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const unitState = await resolveActiveAdminUnit(actor);

  const effectiveUnitId = queryUnitId?.trim() || undefined;
  const pendenciesRes = await listPaymentPendencies(actor, {
    unitId: effectiveUnitId,
  });

  if (isErr(pendenciesRes)) {
    if (pendenciesRes.error.code === "NotFound") {
      // Cross-unit request ALWAYS returns 404 (never 403, AC-7)
      notFound();
    }
    redirect("/admin");
  }

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/pagamentos/pendencias"
    >
      <PaymentPendenciesClient pendencies={pendenciesRes.value} />
    </AdminShell>
  );
}
