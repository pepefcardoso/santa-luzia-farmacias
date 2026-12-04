import Link from "next/link";
import { LEGAL_DOCUMENTS } from "@/lib/legal-documents";
import type { PublicStoreLegalInfoDto } from "@/modules/settings/dto";

export const CONTENT_VERSION = LEGAL_DOCUMENTS.terms.version;
export const STATUS = LEGAL_DOCUMENTS.terms.status;
export const HAS_PLACEHOLDERS = LEGAL_DOCUMENTS.terms.hasPlaceholders;

export function TermsContent({ legal }: { legal: PublicStoreLegalInfoDto }) {
  const legalName = legal.legalName ?? "[[PREENCHER: Razão social]]";
  const cnpj = legal.cnpj ?? "[[PREENCHER: CNPJ]]";
  const rtName = legal.rtName ?? "[[PREENCHER: Farmacêutico(a) RT]]";
  const rtCrf = legal.rtCrf ?? "[[PREENCHER: CRF]]";

  return (
    <>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          1. Identificação da loja
        </h2>
        <p>
          Estes Termos de Uso regulam a utilização do site e da loja online
          operados por <strong>{legalName}</strong>, CNPJ{" "}
          <strong>{cnpj}</strong>, sob responsabilidade técnica de{" "}
          <strong>{rtName}</strong> (CRF <strong>{rtCrf}</strong>).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          2. Produtos oferecidos e área de atendimento
        </h2>
        <p>
          A loja online disponibiliza exclusivamente itens de{" "}
          <strong>perfumaria, cosméticos, higiene pessoal e fraldas</strong>.{" "}
          <strong>Medicamentos não são vendidos pelo site.</strong>
        </p>
        <p>
          Os pedidos destinam-se exclusivamente a retirada em nossas unidades ou
          entrega local no município de <strong>Tubarão-SC</strong>{" "}
          ([[CONFIRMAR COM JURÍDICO: detalhar limites de entrega]]).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          3. Cadastro e conta do cliente
        </h2>
        <p>
          O cliente é responsável pela exatidão dos dados fornecidos e pela
          confidencialidade de suas credenciais de acesso. O tratamento de dados
          pessoais é regido pela nossa{" "}
          <Link href="/privacidade" className="text-brand-700 underline">
            Política de Privacidade
          </Link>
          .
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          4. Preços, disponibilidade e confirmação de pedido
        </h2>
        <p>
          A disponibilidade exibida reflete o estoque operacional da unidade
          escolhida e passa por conferência da equipe antes da confirmação
          definitiva do pedido ([[CONFIRMAR COM JURÍDICO: regras de cancelamento
          por indisponibilidade e estorno]]).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          5. Trocas, devoluções e arrependimento
        </h2>
        <p>
          As condições de troca, devolução e cancelamento estão detalhadas na{" "}
          <Link
            href="/trocas-e-devolucoes"
            className="text-brand-700 underline"
          >
            Política de Trocas e Devoluções
          </Link>
          .
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          6. Disposições gerais
        </h2>
        <p>
          [[CONFIRMAR COM JURÍDICO: disposições finais, limitações de
          responsabilidade e foro aplicável]].
        </p>
      </section>
    </>
  );
}
