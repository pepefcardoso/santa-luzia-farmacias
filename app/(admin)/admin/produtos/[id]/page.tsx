import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isOk } from "@/lib/result";
import {
  getProductById,
  listBrands,
  listCategories,
  listProductImages,
} from "@/modules/catalog/queries";
import {
  authorize,
  getStaffSessionState,
  resolveActiveAdminUnit,
} from "@/modules/identity/queries";
import type { StockMovementDto } from "@/modules/inventory/dto";
import { getStock, listMovements } from "@/modules/inventory/queries";
import { AdminShell } from "../../AdminShell";
import { ProductDetailConsole } from "./ProductDetailConsole";

export const dynamic = "force-dynamic";

export default async function AdminProductDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const state = await getStaffSessionState();
  if (state.status === "unauthenticated") {
    redirect(`/admin/login?next=${encodeURIComponent(`/admin/produtos/${id}`)}`);
  }
  if (state.status === "needs_2fa_enrollment") {
    redirect("/admin/2fa/setup");
  }

  const { actor } = state;
  if (!isOk(authorize(actor, "product.edit"))) {
    redirect("/admin");
  }

  const [unitState, productRes, categoriesRes, brandsRes, imagesRes, stockRes] =
    await Promise.all([
      resolveActiveAdminUnit(actor),
      getProductById(actor, id),
      listCategories(actor),
      listBrands(actor),
      listProductImages(actor, id),
      getStock(actor, id),
    ]);

  if (!isOk(productRes) || !productRes.value) {
    notFound();
  }

  const categories = isOk(categoriesRes) ? categoriesRes.value : [];
  const brands = isOk(brandsRes) ? brandsRes.value : [];
  const images = isOk(imagesRes) ? imagesRes.value : [];
  const stockLevels = isOk(stockRes) ? stockRes.value : [];

  const movementEntries = await Promise.all(
    stockLevels.map(async (level) => {
      const mRes = await listMovements(actor, {
        productId: id,
        unitId: level.unitId,
        limit: 20,
      });
      return [level.unitId, isOk(mRes) ? mRes.value : []] as const;
    }),
  );
  const movementsByUnit: Record<string, StockMovementDto[]> =
    Object.fromEntries(movementEntries);
  const canEditPrice = isOk(authorize(actor, "product.edit_price"));
  const canPublish = isOk(authorize(actor, "product.publish"));

  return (
    <AdminShell
      actor={actor}
      unitState={unitState}
      currentPath="/admin/produtos"
    >
      <div className="space-y-4">
        <Link
          href="/admin/produtos"
          className="inline-block text-sm font-semibold text-brand-700 hover:underline"
        >
          ← Voltar para produtos
        </Link>

        <ProductDetailConsole
          product={productRes.value}
          categories={categories}
          brands={brands}
          images={images}
          stockLevels={stockLevels}
          movementsByUnit={movementsByUnit}
          canEditPrice={canEditPrice}
          canPublish={canPublish}
        />
      </div>
    </AdminShell>
  );
}
