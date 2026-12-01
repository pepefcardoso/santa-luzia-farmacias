import { redirect } from "next/navigation";
import { buildWhatsAppUrl } from "@/lib/data";

export default function GoKm60() {
  const message =
    "Olá! Vim pelo site e gostaria de mais informações. (Unidade KM 60)";
  redirect(buildWhatsAppUrl(1, message));
}
