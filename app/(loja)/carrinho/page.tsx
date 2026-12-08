import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSetting } from "@/modules/settings/queries";
import { CartPageClient } from "./CartPageClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Carrinho | Santa Luzia Farmácias",
  robots: { index: false, follow: false },
};

export default async function CartPage() {
  const storeEnabled = await getSetting("store.enabled", { fresh: true });
  if (!storeEnabled) {
    notFound();
  }

  return <CartPageClient />;
}
