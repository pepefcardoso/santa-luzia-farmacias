import type { Metadata } from "next";
import { getPublicStoreLegalInfo } from "@/modules/settings/queries";
import { AboutStoreContent } from "../legal/_content/about-store";
import { LegalPageShell } from "../legal/_content/LegalPageShell";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const legal = await getPublicStoreLegalInfo();
  const complete = Boolean(
    legal.legalName &&
      legal.cnpj &&
      legal.rtName &&
      legal.rtCrf &&
      legal.afe &&
      legal.sanitaryLicense &&
      legal.dpoEmail,
  );

  return {
    title: "Sobre a Loja Online — Santa Luzia Farmácias",
    description:
      "Dados regulatórios, CNPJ, farmacêutico responsável técnico, AFE, licença sanitária e unidades da Santa Luzia Farmácias em Tubarão-SC.",
    robots: complete
      ? { index: true, follow: true }
      : { index: false, follow: true },
  };
}

export default async function SobreALojaOnlinePage() {
  const legal = await getPublicStoreLegalInfo();

  return (
    <LegalPageShell title="Sobre a Loja Online">
      <AboutStoreContent legal={legal} />
    </LegalPageShell>
  );
}
