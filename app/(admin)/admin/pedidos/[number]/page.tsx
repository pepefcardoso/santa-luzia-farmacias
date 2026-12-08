import { notFound, redirect } from "next/navigation";
import { isErr, isOk } from "@/lib/result";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { getStaffOrderDetail } from "@/modules/orders/queries";
import { getOrderPaymentsForStaff } from "@/modules/payments/queries";
import { AdminShell } from "../../AdminShell";
import { OrderDetailClient } from "./OrderDetailClient";

export const dynamic = "force-dynamic";

export default async function AdminOrderDetailPage({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;

  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect(
      `/admin/login?next=${encodeURIComponent(`/admin/pedidos/${number}`)}`,
    );
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const [unitState, detailRes] = await Promise.all([
    resolveActiveAdminUnit(actor),
    getStaffOrderDetail(actor, number),
  ]);

  if (isErr(detailRes)) {
    if (detailRes.error.code === "NotFound") {
      // Cross-unit staff or missing order ALWAYS receives 404 (never 403, AC-2)
      notFound();
    }
    redirect("/admin/pedidos");
  }

  const paymentsRes = await getOrderPaymentsForStaff(actor, detailRes.value.id);
  const paymentsPanel = isOk(paymentsRes) ? paymentsRes.value : null;

  return (
    <AdminShell actor={actor} unitState={unitState} currentPath="/admin/pedidos">
      <OrderDetailClient
        order={detailRes.value}
        paymentsPanel={paymentsPanel}
      />
    </AdminShell>
  );
}
