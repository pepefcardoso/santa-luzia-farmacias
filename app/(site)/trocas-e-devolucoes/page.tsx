import type { Metadata } from "next";
import { isLegalDocumentIndexable } from "@/lib/legal-documents";
import { getPublicStoreLegalInfo } from "@/modules/settings/queries";
import { LegalPageShell } from "../legal/_content/LegalPageShell";
import {
  CONTENT_VERSION,
  HAS_PLACEHOLDERS,
  ReturnsContent,
  STATUS,
} from "../legal/_content/returns";

export const dynamic = "force-dynamic";

const indexable = isLegalDocumentIndexable({
  status: STATUS,
  hasPlaceholders: HAS_PLACEHOLDERS,
});

export const metadata: Metadata = {
  title: "Política de Trocas e Devoluções — Santa Luzia Farmácias",
  description:
    "Regras de troca, devolução, arrependimento e reembolso na loja online da Santa Luzia Farmácias.",
  robots: indexable
    ? { index: true, follow: true }
    : { index: false, follow: true },
};

export default async function TrocasEDevolucoesPage() {
  const legal = await getPublicStoreLegalInfo();

  return (
    <LegalPageShell
      title="Política de Trocas e Devoluções"
      version={CONTENT_VERSION}
      status={STATUS}
      hasPlaceholders={HAS_PLACEHOLDERS}
    >
      <ReturnsContent legal={legal} />
    </LegalPageShell>
  );
}
