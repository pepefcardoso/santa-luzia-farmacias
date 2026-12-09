import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { isErr } from "@/lib/result";
import type { DeliveryScheduleViewMode } from "@/modules/fulfillment/dto";
import { getDeliverySlotSchedule } from "@/modules/fulfillment/queries";
import {
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import { listStaffDeliveryOrders } from "@/modules/orders/queries";
import { AdminShell } from "../AdminShell";
import { DeliveriesPanelClient } from "./DeliveriesPanelClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Entregas — Painel",
  robots: { index: false, follow: false },
};

const DATE_YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AdminDeliveriesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; date?: string; unit?: string }>;
}) {
  const params = await searchParams;
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=/admin/entregas");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const unitState = await resolveActiveAdminUnit(actor);

  const view: DeliveryScheduleViewMode =
    params.view === "week" ? "week" : "day";
  const dateParam =
    params.date && DATE_YMD_REGEX.test(params.date) ? params.date : undefined;

  let selectedUnitId = unitState.activeUnitId;
  if (params.unit) {
    if (!UUID_REGEX.test(params.unit)) {
      notFound();
    }
    const allowed =
      actor.isAdmin || actor.unitIds.includes(params.unit);
    if (!allowed) {
      notFound();
    }
    const existsInUnits = unitState.units.some((u) => u.id === params.unit);
    if (!existsInUnits) {
      notFound();
    }
    selectedUnitId = params.unit;
  }

  if (!selectedUnitId) {
    return (
      <AdminShell
        actor={actor}
        unitState={unitState}
        currentPath="/admin/entregas"
      >
        <div className="rounded-xl border border-brand-200 bg-white p-6 text-sm text-ink-muted">
          Nenhuma unidade atribuída à sua conta.
        </div>
      </AdminShell>
    );
  }

  const [scheduleRes, ordersRes] = await Promise.all([
    getDeliverySlotSchedule(actor, {
      unitId: selectedUnitId,
      view,
      date: dateParam,
    }),
    listStaffDeliveryOrders(actor, {
      unitId: selectedUnitId,
      limit: 50,
    }),
  ]);

  if (isErr(scheduleRes)) {
    if (scheduleRes.error.code === "NOT_FOUND") {
      notFound();
    }
    redirect("/admin");
  }

  if (isErr(ordersRes)) {
    if (ordersRes.error.code === "NotFound") {
      notFound();
    }
    redirect("/admin");
  }

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/entregas"
    >
      <DeliveriesPanelClient
        schedule={scheduleRes.value}
        orders={ordersRes.value}
        units={unitState.units}
        selectedUnitId={selectedUnitId}
      />
    </AdminShell>
  );
}
