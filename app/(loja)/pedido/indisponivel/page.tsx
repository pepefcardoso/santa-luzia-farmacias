import type { Metadata } from "next";
import { OrderUnavailableView } from "../_components/OrderUnavailableView";

export const metadata: Metadata = {
  title: "Pedido indisponível — Santa Luzia Farmácias",
  robots: { index: false, follow: false },
};

export default function PedidoIndisponivelPage() {
  return <OrderUnavailableView />;
}
