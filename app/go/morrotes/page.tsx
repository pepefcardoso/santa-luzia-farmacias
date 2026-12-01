import { redirect } from "next/navigation";
import { buildWhatsAppUrl } from "@/lib/data";

export default function GoMorrotes() {
  const message =
    "Olá! Vim pelo site e gostaria de mais informações. (Unidade Morrotes)";
  redirect(buildWhatsAppUrl(2, message));
}
