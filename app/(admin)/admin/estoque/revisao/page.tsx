import { redirect } from "next/navigation";
import { isOk } from "@/lib/result";
import { listCategories } from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import type { StockReviewPresetFilter } from "@/modules/inventory/dto";
import { listStockReview } from "@/modules/inventory/queries";
import { AdminShell } from "../../AdminShell";
import { StockReviewConsole } from "./StockReviewConsole";

export const dynamic = "force-dynamic";

function firstString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AdminStockReviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect("/admin/login?next=%2Fadmin%2Festoque%2Frevisao");
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  const unitState = await resolveActiveAdminUnit(actor);
  const authorizedUnits = unitState.units.filter((u) =>
    isOk(authorize(actor, "stock.view", { unitId: u.id })),
  );

  if (authorizedUnits.length === 0) {
    redirect("/admin");
  }

  const params = await searchParams;
  const requestedUnitId = firstString(params.unitId);
  const selectedUnit =
    authorizedUnits.find((u) => u.id === requestedUnitId) ??
    authorizedUnits.find((u) => u.id === unitState.activeUnitId) ??
    authorizedUnits[0]!;

  const query = firstString(params.q)?.trim() || undefined;
  const categoryId = firstString(params.categoryId) || undefined;
  const rawPreset = firstString(params.preset);
  const preset: StockReviewPresetFilter =
    rawPreset === "out_of_stock" ||
    rawPreset === "low_stock" ||
    rawPreset === "stale"
      ? rawPreset
      : "all";
  const cursorName = firstString(params.cursorName);
  const cursorId = firstString(params.cursorId);
  const cursor =
    cursorName && cursorId ? { name: cursorName, id: cursorId } : null;

  const [reviewRes, categoriesRes] = await Promise.all([
    listStockReview(actor, {
      unitId: selectedUnit.id,
      query,
      categoryId,
      preset,
      cursor,
      limit: 50,
    }),
    listCategories(actor),
  ]);

  const pageData = isOk(reviewRes)
    ? reviewRes.value
    : {
        unitId: selectedUnit.id,
        items: [],
        nextCursor: null,
        lowThreshold: 3,
        reviewStaleDays: 30,
        bigChangeConfirmPct: 50,
      };

  const categories = isOk(categoriesRes) ? categoriesRes.value : [];

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/estoque/revisao"
    >
      <StockReviewConsole
        actorId={actor.id}
        units={authorizedUnits}
        selectedUnit={selectedUnit}
        categories={categories}
        pageData={pageData}
        initialFilters={{
          query: query ?? "",
          categoryId: categoryId ?? "",
          preset,
          hasCursor: Boolean(cursor),
        }}
      />
    </AdminShell>
  );
}
