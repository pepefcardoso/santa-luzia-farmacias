import { redirect } from "next/navigation";
import { z } from "zod";
import { isErr, isOk } from "@/lib/result";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { ADMIN_ORDER_TABS, type AdminOrderTab } from "@/modules/orders/dto";
import { listStaffOrders } from "@/modules/orders/queries";
import { AdminShell } from "../AdminShell";
import { OrdersQueueClient } from "./OrdersQueueClient";

export const dynamic = "force-dynamic";

const searchParamsSchema = z.object({
  aba: z.enum(ADMIN_ORDER_TABS).optional(),
  de: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  ate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  fiscal: z.enum(["pendente"]).optional(),
  cursor: z.string().optional(),
});

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Fpedidos");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const unitState = await resolveActiveAdminUnit(actor);

  const canViewOrders =
    actor.isAdmin ||
    unitState.units.some((u) =>
      isOk(authorize(actor, "order.view_unit", { unitId: u.id })),
    );
  if (!canViewOrders) {
    redirect("/admin");
  }

  const rawParams = await searchParams;
  const pickFirst = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;

  const parsed = searchParamsSchema.safeParse({
    aba: pickFirst(rawParams.aba),
    de: pickFirst(rawParams.de),
    ate: pickFirst(rawParams.ate),
    fiscal: pickFirst(rawParams.fiscal),
    cursor: pickFirst(rawParams.cursor),
  });

  const activeTab: AdminOrderTab = parsed.success
    ? (parsed.data.aba ?? "pending")
    : "pending";
  const dateFrom = parsed.success ? (parsed.data.de ?? "") : "";
  const dateTo = parsed.success ? (parsed.data.ate ?? "") : "";
  const fiscalPendingOnly = parsed.success && parsed.data.fiscal === "pendente";
  const cursor = parsed.success ? parsed.data.cursor : undefined;

  const listRes = await listStaffOrders(actor, {
    unitId: unitState.activeUnitId ?? undefined,
    tab: activeTab,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    fiscalPendingOnly,
    cursor,
  });

  const initialData = isErr(listRes)
    ? {
        items: [],
        nextCursor: null,
        counts: {
          pending: 0,
          awaiting_payment: 0,
          preparing: 0,
          ready: 0,
          completed: 0,
          cancelled: 0,
        },
        fiscalPendingCount: 0,
      }
    : listRes.value;

  const activeUnit = unitState.units.find(
    (u) => u.id === unitState.activeUnitId,
  );

  return (
    <AdminShell actor={actor} unitState={unitState} currentPath="/admin/pedidos">
      <OrdersQueueClient
        initialData={initialData}
        activeTab={activeTab}
        activeUnitId={unitState.activeUnitId}
        activeUnitName={activeUnit ? activeUnit.name : "Todas as unidades"}
        showUnitBadge={!unitState.activeUnitId}
        initialDateFrom={dateFrom}
        initialDateTo={dateTo}
        fiscalPendingOnly={fiscalPendingOnly}
      />
    </AdminShell>
  );
}
