import type { PublicStoreLegalInfoDto } from "@/modules/settings/dto";

export function AboutStoreContent({
  legal,
}: {
  legal: PublicStoreLegalInfoDto;
}) {
  const legalName = legal.legalName ?? "[[PREENCHER: Razão social]]";
  const cnpj = legal.cnpj ?? "[[PREENCHER: CNPJ]]";
  const rtName = legal.rtName ?? "[[PREENCHER: Farmacêutico(a) RT]]";
  const rtCrf = legal.rtCrf ?? "[[PREENCHER: CRF]]";
  const afe = legal.afe ?? "[[PREENCHER: AFE/Anvisa]]";
  const sanitaryLicense =
    legal.sanitaryLicense ?? "[[PREENCHER: Licença sanitária]]";
  const dpoEmail = legal.dpoEmail ?? "[[PREENCHER: E-mail do encarregado]]";

  return (
    <>
      <section className="rounded-lg border border-brand-200 bg-brand-50 p-4 space-y-2">
        <h2 className="font-display text-lg font-semibold text-brand-900">
          Aviso importante: não vendemos medicamentos pela loja online
        </h2>
        <p className="text-sm text-ink">
          Nossa loja online disponibiliza <strong>exclusivamente</strong>{" "}
          produtos de perfumaria, cosméticos, higiene pessoal e fraldas, para
          retirada em loja ou entrega em Tubarão-SC.{" "}
          <strong>
            Medicamentos não são vendidos nem reservados pelo site.
          </strong>{" "}
          Para orientação farmacêutica ou informações sobre medicamentos,
          procure presencialmente uma de nossas unidades.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl font-semibold text-ink">
          Dados cadastrais e regulatórios
        </h2>
        <dl className="grid gap-3 rounded-lg border border-brand-200 bg-white p-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold uppercase text-ink-muted">
              Razão social
            </dt>
            <dd className="mt-0.5 font-medium text-ink">{legalName}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-ink-muted">
              CNPJ
            </dt>
            <dd className="mt-0.5 font-medium text-ink">{cnpj}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-ink-muted">
              Farmacêutico(a) Responsável Técnico(a)
            </dt>
            <dd className="mt-0.5 font-medium text-ink">
              {rtName} — CRF {rtCrf}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-ink-muted">
              Autorização de Funcionamento (AFE)
            </dt>
            <dd className="mt-0.5 font-medium text-ink">{afe}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-ink-muted">
              Licença / Alvará Sanitário
            </dt>
            <dd className="mt-0.5 font-medium text-ink">{sanitaryLicense}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase text-ink-muted">
              Encarregado de Dados (DPO / LGPD)
            </dt>
            <dd className="mt-0.5 font-medium text-ink">
              {legal.dpoEmail ? (
                <a
                  href={`mailto:${legal.dpoEmail}`}
                  className="text-brand-700 underline"
                >
                  {legal.dpoEmail}
                </a>
              ) : (
                dpoEmail
              )}
            </dd>
          </div>
        </dl>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-ink">
          Unidades físicas e canais de contato
        </h2>
        {legal.units.length === 0 ? (
          <p className="text-ink-muted">
            Endereços e telefones das unidades em Tubarão-SC em atualização.
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {legal.units.map((u) => (
              <div
                key={u.id}
                className="rounded-lg border border-brand-200 bg-white p-4 space-y-1"
              >
                <h3 className="font-display text-base font-semibold text-ink">
                  {u.name}
                </h3>
                <p className="text-xs text-ink-muted">
                  {u.addressLine}
                  {u.neighborhood ? ` — ${u.neighborhood}` : ""}
                  {u.city ? `, ${u.city}/${u.state}` : ""}
                  {u.cep ? ` · CEP ${u.cep}` : ""}
                </p>
                {u.phone ? (
                  <p className="text-xs text-ink">Telefone: {u.phone}</p>
                ) : null}
                {u.whatsapp ? (
                  <p className="text-xs text-ink">WhatsApp: {u.whatsapp}</p>
                ) : null}
                {u.email ? (
                  <p className="text-xs text-ink">E-mail: {u.email}</p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
