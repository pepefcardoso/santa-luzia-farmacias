import type { Metadata } from "next";
import { isLegalDocumentIndexable } from "@/lib/legal-documents";
import { getPublicStoreLegalInfo } from "@/modules/settings/queries";
import { LegalPageShell } from "../legal/_content/LegalPageShell";
import {
  CONTENT_VERSION,
  HAS_PLACEHOLDERS,
  PrivacyContent,
  STATUS,
} from "../legal/_content/privacy";

export const dynamic = "force-dynamic";

const indexable = isLegalDocumentIndexable({
  status: STATUS,
  hasPlaceholders: HAS_PLACEHOLDERS,
});

export const metadata: Metadata = {
  title: "Política de Privacidade — Santa Luzia Farmácias",
  description:
    "Como a Santa Luzia Farmácias trata seus dados pessoais, cookies utilizados e canal do encarregado (DPO).",
  robots: indexable
    ? { index: true, follow: true }
    : { index: false, follow: true },
};

export default async function PrivacidadePage() {
  const legal = await getPublicStoreLegalInfo();

  return (
    <LegalPageShell
      title="Política de Privacidade"
      version={CONTENT_VERSION}
      status={STATUS}
      hasPlaceholders={HAS_PLACEHOLDERS}
    >
      <PrivacyContent legal={legal} />
    </LegalPageShell>
  );
}
