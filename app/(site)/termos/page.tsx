import type { Metadata } from "next";
import { isLegalDocumentIndexable } from "@/lib/legal-documents";
import { getPublicStoreLegalInfo } from "@/modules/settings/queries";
import { LegalPageShell } from "../legal/_content/LegalPageShell";
import {
  CONTENT_VERSION,
  HAS_PLACEHOLDERS,
  STATUS,
  TermsContent,
} from "../legal/_content/terms";

export const dynamic = "force-dynamic";

const indexable = isLegalDocumentIndexable({
  status: STATUS,
  hasPlaceholders: HAS_PLACEHOLDERS,
});

export const metadata: Metadata = {
  title: "Termos de Uso — Santa Luzia Farmácias",
  description:
    "Termos e condições de uso do site e da loja online da Santa Luzia Farmácias em Tubarão-SC.",
  robots: indexable
    ? { index: true, follow: true }
    : { index: false, follow: true },
};

export default async function TermosPage() {
  const legal = await getPublicStoreLegalInfo();

  return (
    <LegalPageShell
      title="Termos de Uso"
      version={CONTENT_VERSION}
      status={STATUS}
      hasPlaceholders={HAS_PLACEHOLDERS}
    >
      <TermsContent legal={legal} />
    </LegalPageShell>
  );
}
