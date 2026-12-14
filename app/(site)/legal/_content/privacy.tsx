import Link from "next/link";
import { APP_COOKIES_CATALOG } from "@/lib/auth-constants";
import { LEGAL_DOCUMENTS } from "@/lib/legal-documents";
import type { PublicStoreLegalInfoDto } from "@/modules/settings/dto";

export const CONTENT_VERSION = LEGAL_DOCUMENTS.privacy.version;
export const STATUS = LEGAL_DOCUMENTS.privacy.status;
export const HAS_PLACEHOLDERS = LEGAL_DOCUMENTS.privacy.hasPlaceholders;

export function PrivacyContent({ legal }: { legal: PublicStoreLegalInfoDto }) {
  const legalName = legal.legalName ?? "[[PREENCHER: Razão social]]";
  const cnpj = legal.cnpj ?? "[[PREENCHER: CNPJ]]";
  const dpoEmail = legal.dpoEmail ?? "[[PREENCHER: E-mail do encarregado (DPO)]]";

  return (
    <>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          1. Controlador dos dados
        </h2>
        <p>
          Os dados pessoais tratados neste site e na loja online são de
          responsabilidade de <strong>{legalName}</strong>, inscrita no CNPJ sob
          o nº <strong>{cnpj}</strong>.
        </p>
        <p>
          <strong>Canal do Encarregado pelo Tratamento de Dados (DPO):</strong>{" "}
          {legal.dpoEmail ? (
            <a
              href={`mailto:${legal.dpoEmail}`}
              className="text-brand-700 underline"
            >
              {legal.dpoEmail}
            </a>
          ) : (
            <span>{dpoEmail}</span>
          )}
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          2. Dados coletados, finalidades e bases legais
        </h2>
        <p className="text-ink-muted">
          Coletamos apenas o mínimo necessário para operar sua conta, separar e
          entregar seus pedidos de perfumaria, cosméticos, higiene e fraldas em
          Tubarão-SC, e manter a segurança da plataforma.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-brand-200 text-left text-xs">
            <thead className="bg-brand-50">
              <tr>
                <th scope="col" className="border border-brand-200 px-3 py-2 font-semibold">
                  Finalidade
                </th>
                <th scope="col" className="border border-brand-200 px-3 py-2 font-semibold">
                  Dados tratados
                </th>
                <th scope="col" className="border border-brand-200 px-3 py-2 font-semibold">
                  Base legal
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="border border-brand-200 px-3 py-2">
                  Cadastro, autenticação e segurança da conta
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  Nome, e-mail, telefone (opcional) e credencial protegida
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  [[CONFIRMAR COM JURÍDICO]]
                </td>
              </tr>
              <tr>
                <td className="border border-brand-200 px-3 py-2">
                  Processamento, retirada e entrega de pedidos
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  Nome, e-mail, telefone, endereço de entrega (quando aplicável) e itens do pedido
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  [[CONFIRMAR COM JURÍDICO]]
                </td>
              </tr>
              <tr>
                <td className="border border-brand-200 px-3 py-2">
                  CPF opcional para nota fiscal
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  CPF (opcional, armazenado de forma cifrada e excluído após o prazo definido)
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  [[CONFIRMAR COM JURÍDICO]]
                </td>
              </tr>
              <tr>
                <td className="border border-brand-200 px-3 py-2">
                  Comunicações promocionais (opcional)
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  E-mail e registro de consentimento
                </td>
                <td className="border border-brand-200 px-3 py-2">
                  Consentimento expresso do titular (revogável a qualquer momento)
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="text-xs text-ink-muted">
          Dados completos de cartão de pagamento (número do cartão e código de
          segurança) nunca trafegam nem são armazenados em nossos servidores.
          Também não solicitamos nem armazenamos receitas médicas, pois a loja
          online não comercializa medicamentos.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          3. Operadores de dados
        </h2>
        <p>
          Para viabilizar a operação técnica da loja, compartilhamos dados
          estritamente necessários com operadores contratados:
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Hospedagem e infraestrutura:</strong> servidor próprio da
            operação (VPS dedicada Contabo).
          </li>
          <li>
            <strong>Envio de e-mails transacionais (SMTP):</strong> provedor de
            e-mail utilizado para verificação de conta e avisos de pedido
            (Amazon SES — região sa-east-1, com fallback Resend).
          </li>
          <li>
            <strong>Meios de pagamento (quando habilitados):</strong> provedores
            de pagamento responsáveis por Pix e cartão online.
          </li>
          <li>
            <strong>Provedor de rotas (quando a entrega local estiver ativa):</strong>{" "}
            serviço utilizado para cálculo de área e frete em Tubarão-SC.
          </li>
          <li>
            <strong>Monitoramento técnico de erros:</strong> instância própria
            auto-hospedada (GlitchTip), configurada sem coleta de dados pessoais
            identificáveis.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          4. Cookies utilizados
        </h2>
        <p>
          Utilizamos exclusivamente cookies estritamente necessários ao
          funcionamento da loja, autenticação e preferência de unidade. Não
          utilizamos trackers de publicidade nem cookies de terceiros sem
          consentimento prévio.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse border border-brand-200 text-left text-xs">
            <thead className="bg-brand-50">
              <tr>
                <th scope="col" className="border border-brand-200 px-3 py-2 font-semibold">
                  Cookie
                </th>
                <th scope="col" className="border border-brand-200 px-3 py-2 font-semibold">
                  Finalidade
                </th>
                <th scope="col" className="border border-brand-200 px-3 py-2 font-semibold">
                  Duração
                </th>
              </tr>
            </thead>
            <tbody>
              {APP_COOKIES_CATALOG.map((cookie) => (
                <tr key={cookie.name}>
                  <td className="border border-brand-200 px-3 py-2 font-mono">
                    {cookie.name}
                  </td>
                  <td className="border border-brand-200 px-3 py-2">
                    {cookie.purpose}
                  </td>
                  <td className="border border-brand-200 px-3 py-2">
                    {cookie.duration}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          5. Retenção de dados
        </h2>
        <p>
          Mantemos os dados pessoais somente pelo período necessário às
          finalidades informadas e ao cumprimento de obrigações legais e
          regulatórias ([[PREENCHER / CONFIRMAR COM JURÍDICO: prazos específicos
          de retenção]]).
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          6. Direitos do titular e como exercer
        </h2>
        <p>
          Você pode consultar, atualizar seus consentimentos ou solicitar a
          exportação ou eliminação de seus dados pessoais pela área{" "}
          <Link href="/conta/privacidade" className="text-brand-700 underline">
            Minha conta → Privacidade
          </Link>{" "}
          ou enviando mensagem para o Encarregado de Dados (DPO):{" "}
          <strong>{dpoEmail}</strong>.
        </p>
      </section>
    </>
  );
}
