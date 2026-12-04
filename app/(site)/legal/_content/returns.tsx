import { LEGAL_DOCUMENTS } from "@/lib/legal-documents";
import type { PublicStoreLegalInfoDto } from "@/modules/settings/dto";

export const CONTENT_VERSION = LEGAL_DOCUMENTS.returns.version;
export const STATUS = LEGAL_DOCUMENTS.returns.status;
export const HAS_PLACEHOLDERS = LEGAL_DOCUMENTS.returns.hasPlaceholders;

export function ReturnsContent({ legal }: { legal: PublicStoreLegalInfoDto }) {
  const legalName = legal.legalName ?? "[[PREENCHER: Razão social]]";
  const cnpj = legal.cnpj ?? "[[PREENCHER: CNPJ]]";

  return (
    <>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          1. Identificação e canais para solicitação
        </h2>
        <p>
          Esta política aplica-se às compras realizadas na loja online operada
          por <strong>{legalName}</strong> (CNPJ <strong>{cnpj}</strong>).
        </p>
        <p>
          Para solicitar troca, devolução ou cancelamento, entre em contato
          pelos canais oficiais das nossas unidades em Tubarão-SC informando o
          número do pedido ([[PREENCHER: canal principal e horário de
          atendimento]]).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          2. Direito de arrependimento
        </h2>
        <p>
          [[CONFIRMAR COM JURÍDICO: prazo e condições para devolução por
          arrependimento de compras realizadas à distância]].
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          3. Avaria, defeito ou divergência no pedido
        </h2>
        <p>
          Caso o item chegue avariado, com defeito ou diferente do pedido,
          comunique nossa equipe assim que identificar o problema
          ([[CONFIRMAR COM JURÍDICO: prazo e procedimento de substituição ou
          reembolso]]).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          4. Condições dos produtos devolvidos
        </h2>
        <p>
          [[CONFIRMAR COM JURÍDICO / RT: condições de embalagem original, lacre
          intacto para produtos de higiene, cosméticos, perfumaria e fraldas]].
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          5. Reembolso e estorno
        </h2>
        <p>
          [[PREENCHER / CONFIRMAR COM JURÍDICO: prazos e meios de estorno para
          Pix, cartão online e pagamento realizado na retirada]].
        </p>
      </section>
    </>
  );
}
