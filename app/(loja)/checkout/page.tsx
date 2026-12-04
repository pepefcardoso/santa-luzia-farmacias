import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCheckoutPageData } from "@/modules/orders/queries";
import { CheckoutPageClient } from "./CheckoutPageClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Finalizar pedido | Santa Luzia Farmácias",
  robots: { index: false, follow: false },
};

export default async function CheckoutPage() {
  const data = await getCheckoutPageData();
  if (!data.storeEnabled) {
    notFound();
  }

  return <CheckoutPageClient initialData={data} />;
}
