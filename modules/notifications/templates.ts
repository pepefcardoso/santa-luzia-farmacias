import { buildAppUrl } from "@/lib/url";
import type {
  EmailTemplateDataMap,
  EmailTemplateName,
  OrderEmailData,
  RenderedEmail,
} from "./dto";

function buildDeliveryEmailParagraphs(d: OrderEmailData): string[] {
  if (d.fulfillmentType !== "delivery") return [];
  const lines: string[] = [];
  const shippingText = d.shippingBrl ? ` (Frete: ${d.shippingBrl})` : "";
  lines.push(`Tipo de recebimento: Entrega em domicílio${shippingText}.`);
  if (d.deliverySlotLabel) {
    lines.push(`Janela de entrega agendada: ${d.deliverySlotLabel}.`);
  }
  if (d.deliveryAddressMasked) {
    lines.push(`Endereço (parcial): ${d.deliveryAddressMasked}.`);
  }
  return lines;
}

const FOOTER_TEXT = "Farmácias Santa Luzia — Tubarão/SC";

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

function renderLayout(params: {
  title: string;
  greeting: string;
  bodyParagraphs: string[];
  ctaLabel: string;
  ctaUrl: string;
  footnote?: string;
  footerText?: string;
}): { text: string; html: string } {
  const {
    title,
    greeting,
    bodyParagraphs,
    ctaLabel,
    ctaUrl,
    footnote,
    footerText = FOOTER_TEXT,
  } = params;

  const textLines = [
    greeting,
    "",
    ...bodyParagraphs,
    "",
    `${ctaLabel}: ${ctaUrl}`,
    ...(footnote ? ["", footnote] : []),
    "",
    "--",
    footerText,
  ];

  const htmlParagraphs = bodyParagraphs
    .map((p) => `<p style="margin:0 0 12px 0;">${escapeHtml(p)}</p>`)
    .join("");

  const htmlFootnote = footnote
    ? `<p style="margin:16px 0 0 0;font-size:13px;color:#555555;">${escapeHtml(footnote)}</p>`
    : "";

  const escapedUrl = escapeHtml(ctaUrl);

  const html = [
    "<!doctype html>",
    '<html lang="pt-BR">',
    "<head>",
    '<meta charset="utf-8" />',
    `<title>${escapeHtml(title)}</title>`,
    "</head>",
    '<body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1f2937;background-color:#f9fafb;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:24px;">',
    `<h1 style="margin:0 0 16px 0;font-size:20px;color:#111827;">${escapeHtml(title)}</h1>`,
    `<p style="margin:0 0 12px 0;">${escapeHtml(greeting)}</p>`,
    htmlParagraphs,
    `<p style="margin:20px 0;"><a href="${escapedUrl}" style="display:inline-block;padding:10px 18px;background-color:#0f766e;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">${escapeHtml(ctaLabel)}</a></p>`,
    `<p style="margin:0;font-size:12px;color:#6b7280;word-break:break-all;">Se o botão não funcionar, copie e cole este link no navegador: ${escapedUrl}</p>`,
    htmlFootnote,
    `<hr style="margin:24px 0 12px 0;border:none;border-top:1px solid #e5e7eb;" />`,
    `<footer style="font-size:12px;color:#6b7280;">${escapeHtml(footerText)}</footer>`,
    "</div>",
    "</body>",
    "</html>",
  ].join("");

  return {
    text: textLines.join("\n"),
    html,
  };
}

export function renderEmailTemplate<T extends EmailTemplateName>(
  template: T,
  data: EmailTemplateDataMap[T],
  options?: { baseUrl?: string },
): RenderedEmail {
  const actionUrl = buildAppUrl(data.actionPath, { baseUrl: options?.baseUrl });

  switch (template) {
    case "auth.verify_email": {
      const d = data as EmailTemplateDataMap["auth.verify_email"];
      const expiryNote = d.expiresInMinutes
        ? `Este link expira em ${d.expiresInMinutes} minutos.`
        : "Este link é temporário e de uso único.";
      const subject = "Confirme seu e-mail — Farmácias Santa Luzia";
      const rendered = renderLayout({
        title: "Confirme seu e-mail",
        greeting: `Olá, ${d.name}!`,
        bodyParagraphs: [
          "Recebemos seu cadastro nas Farmácias Santa Luzia.",
          "Clique no botão abaixo para confirmar seu endereço de e-mail e ativar sua conta.",
        ],
        ctaLabel: "Confirmar e-mail",
        ctaUrl: actionUrl,
        footnote: `${expiryNote} Se você não criou esta conta, ignore esta mensagem.`,
      });
      return { subject, ...rendered };
    }

    case "auth.reset_password": {
      const d = data as EmailTemplateDataMap["auth.reset_password"];
      const expiryNote = d.expiresInMinutes
        ? `Este link expira em ${d.expiresInMinutes} minutos.`
        : "Este link é temporário e de uso único.";
      const subject = "Redefinição de senha — Farmácias Santa Luzia";
      const rendered = renderLayout({
        title: "Redefinição de senha",
        greeting: `Olá, ${d.name}!`,
        bodyParagraphs: [
          "Recebemos uma solicitação para redefinir a senha da sua conta nas Farmácias Santa Luzia.",
          "Clique no botão abaixo para escolher uma nova senha.",
        ],
        ctaLabel: "Redefinir senha",
        ctaUrl: actionUrl,
        footnote: `${expiryNote} Se você não solicitou a redefinição, nenhuma alteração será feita.`,
      });
      return { subject, ...rendered };
    }

    case "staff.invite": {
      const d = data as EmailTemplateDataMap["staff.invite"];
      const expiryNote = d.expiresInHours
        ? `Este convite expira em ${d.expiresInHours} horas.`
        : "Este convite é temporário e de uso único.";
      const subject = "Convite para o painel da equipe — Farmácias Santa Luzia";
      const rendered = renderLayout({
        title: "Convite para a equipe",
        greeting: `Olá, ${d.name}!`,
        bodyParagraphs: [
          `Você recebeu um convite para acessar o painel administrativo das Farmácias Santa Luzia com o perfil "${d.role}".`,
          "Clique no botão abaixo para definir sua senha e configurar a autenticação em dois fatores (2FA).",
        ],
        ctaLabel: "Aceitar convite",
        ctaUrl: actionUrl,
        footnote: `${expiryNote} Caso não reconheça este convite, ignore esta mensagem.`,
      });
      return { subject, ...rendered };
    }

    case "staff.reset_password": {
      const d = data as EmailTemplateDataMap["staff.reset_password"];
      const expiryNote = d.expiresInMinutes
        ? `Este link expira em ${d.expiresInMinutes} minutos.`
        : "Este link é temporário e de uso único.";
      const subject =
        "Redefinição de senha da equipe — Farmácias Santa Luzia";
      const rendered = renderLayout({
        title: "Redefinição de senha da equipe",
        greeting: `Olá, ${d.name}!`,
        bodyParagraphs: [
          "Recebemos uma solicitação para redefinir a senha da sua conta de equipe no painel das Farmácias Santa Luzia.",
          "Clique no botão abaixo para criar uma nova senha.",
        ],
        ctaLabel: "Redefinir senha",
        ctaUrl: actionUrl,
        footnote: `${expiryNote} Se você não solicitou esta alteração, avise a administração imediatamente.`,
      });
      return { subject, ...rendered };
    }

    case "order.received": {
      const d = data as EmailTemplateDataMap["order.received"];
      const contactLine = d.unitPhone
        ? `Unidade escolhida: ${d.unitName} (${d.unitPhone}).`
        : `Unidade escolhida: ${d.unitName}.`;
      return {
        subject: `Pedido ${d.orderNumber} recebido — Santa Luzia Farmácias`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} recebido`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Recebemos o seu pedido ${d.orderNumber} no valor total de ${d.totalBrl}.`,
            contactLine,
            ...buildDeliveryEmailParagraphs(d),
            "Nossa equipe vai conferir os itens em estoque e enviar uma confirmação em até 1 hora útil.",
          ],
          ctaLabel: "Acompanhar pedido",
          ctaUrl: actionUrl,
          footnote:
            "Por segurança, este link é pessoal e não deve ser compartilhado.",
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.staff_new": {
      const d = data as EmailTemplateDataMap["order.staff_new"];
      return {
        subject: `Novo pedido ${d.orderNumber} (${d.unitName}) — Santa Luzia`,
        ...renderLayout({
          title: `Novo pedido ${d.orderNumber}`,
          greeting: `Equipe ${d.unitName},`,
          bodyParagraphs: [
            `Um novo pedido (${d.orderNumber}) no valor de ${d.totalBrl} aguarda confirmação no painel.`,
            ...(d.fulfillmentType === "delivery"
              ? [
                  `Modalidade: Entrega em domicílio${d.deliverySlotLabel ? ` — Janela: ${d.deliverySlotLabel}` : ""}.`,
                ]
              : []),
            "Acesse o painel administrativo para conferir a disponibilidade e confirmar o pedido.",
          ],
          ctaLabel: "Abrir pedido no painel",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.confirmed_pay_at_store": {
      const d = data as EmailTemplateDataMap["order.confirmed_pay_at_store"];
      return {
        subject: `Pedido ${d.orderNumber} confirmado — pagamento na retirada`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} confirmado`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Seu pedido ${d.orderNumber} (${d.totalBrl}) foi confirmado pela unidade ${d.unitName}.`,
            `O pagamento será feito na retirada. O prazo de reserva é de até ${d.pickupHoldHours} horas.`,
            "Avisaremos por e-mail assim que o pedido estiver separado e pronto para retirada.",
          ],
          ctaLabel: "Acompanhar pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.payment_link": {
      const d = data as EmailTemplateDataMap["order.payment_link"];
      const deadlineClause = d.paymentLinkDeadline
        ? ` até ${d.paymentLinkDeadline}`
        : "";
      return {
        subject: `Pedido ${d.orderNumber} confirmado — link para pagamento`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} aguardando pagamento`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Seu pedido ${d.orderNumber} (${d.totalBrl}) foi confirmado pela unidade ${d.unitName}.`,
            ...buildDeliveryEmailParagraphs(d),
            `Para garantir a reserva dos itens, conclua o pagamento pelo link abaixo${deadlineClause}.`,
          ],
          ctaLabel: "Pagar pedido",
          ctaUrl: actionUrl,
          footnote:
            "Por segurança, este link é pessoal e não deve ser compartilhado.",
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.paid": {
      const d = data as EmailTemplateDataMap["order.paid"];
      const nextStepLine =
        d.fulfillmentType === "delivery"
          ? "Nossa equipe iniciará a separação dos itens para envio na janela de entrega agendada."
          : "Nossa equipe iniciará a separação dos itens e avisará por e-mail assim que o pedido estiver pronto para retirada.";
      return {
        subject: `Pagamento confirmado — Pedido ${d.orderNumber}`,
        ...renderLayout({
          title: `Pagamento confirmado — Pedido ${d.orderNumber}`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Recebemos a confirmação do pagamento do seu pedido ${d.orderNumber} (${d.totalBrl}) na unidade ${d.unitName}.`,
            ...buildDeliveryEmailParagraphs(d),
            nextStepLine,
          ],
          ctaLabel: "Acompanhar pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.adjusted": {
      const d = data as EmailTemplateDataMap["order.adjusted"];
      const reasonText = d.reasonLabel
        ? `Motivo informado: ${d.reasonLabel}.`
        : "Houve ajuste de disponibilidade em um ou mais itens.";
      return {
        subject: `Pedido ${d.orderNumber} atualizado — novo total ${d.totalBrl}`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} atualizado`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `A unidade ${d.unitName} ajustou as quantidades do seu pedido ${d.orderNumber}.`,
            reasonText,
            `Novo valor total: ${d.totalBrl}.`,
          ],
          ctaLabel: "Ver detalhes do pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.rejected": {
      const d = data as EmailTemplateDataMap["order.rejected"];
      const reasonText = d.reasonLabel
        ? `Motivo: ${d.reasonLabel}.`
        : "Não foi possível atender ao pedido no momento.";
      return {
        subject: `Pedido ${d.orderNumber} não confirmado — Santa Luzia Farmácias`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} recusado`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Infelizmente a unidade ${d.unitName} não pôde confirmar o pedido ${d.orderNumber}.`,
            reasonText,
            d.unitPhone
              ? `Em caso de dúvida, fale com a unidade pelo telefone ${d.unitPhone}.`
              : "Em caso de dúvida, entre em contato com a unidade.",
          ],
          ctaLabel: "Ver pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.ready": {
      const d = data as EmailTemplateDataMap["order.ready"];
      return {
        subject: `Pedido ${d.orderNumber} pronto para retirada — ${d.unitName}`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} pronto para retirada`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Seu pedido ${d.orderNumber} (${d.totalBrl}) já está separado e pronto para retirada na unidade ${d.unitName}.`,
            `Prazo de guarda na loja: até ${d.pickupHoldHours} horas.`,
            d.unitPhone ? `Contato da unidade: ${d.unitPhone}.` : "",
          ].filter(Boolean),
          ctaLabel: "Ver instruções de retirada",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.out_for_delivery": {
      const d = data as EmailTemplateDataMap["order.out_for_delivery"];
      return {
        subject: `Pedido ${d.orderNumber} saiu para entrega — ${d.unitName}`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} saiu para entrega`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Seu pedido ${d.orderNumber} saiu para entrega a partir da unidade ${d.unitName}.`,
            ...(d.deliverySlotLabel
              ? [`Janela de entrega prevista: ${d.deliverySlotLabel}.`]
              : []),
            ...(d.deliveryAddressMasked
              ? [`Endereço (parcial): ${d.deliveryAddressMasked}.`]
              : []),
            d.unitPhone
              ? `Em caso de dúvida, fale com a unidade pelo telefone ${d.unitPhone}.`
              : "Acompanhe o status da entrega pelo link abaixo.",
          ],
          ctaLabel: "Acompanhar pedido",
          ctaUrl: actionUrl,
          footnote:
            "Por segurança, este link é pessoal e não deve ser compartilhado.",
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.rescheduled": {
      const d = data as EmailTemplateDataMap["order.rescheduled"];
      return {
        subject: `Janela de entrega alterada — Pedido ${d.orderNumber}`,
        ...renderLayout({
          title: `Entrega reagendada — Pedido ${d.orderNumber}`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `A janela de entrega do seu pedido ${d.orderNumber} na unidade ${d.unitName} foi atualizada.`,
            ...(d.deliverySlotLabel
              ? [`Nova janela de entrega: ${d.deliverySlotLabel}.`]
              : []),
            ...(d.deliveryAddressMasked
              ? [`Endereço (parcial): ${d.deliveryAddressMasked}.`]
              : []),
            d.unitPhone
              ? `Caso precise de ajuda, fale com a unidade pelo telefone ${d.unitPhone}.`
              : "Você pode consultar os detalhes atualizados do pedido pelo link abaixo.",
          ],
          ctaLabel: "Acompanhar pedido",
          ctaUrl: actionUrl,
          footnote:
            "Por segurança, este link é pessoal e não deve ser compartilhado.",
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.expired": {
      const d = data as EmailTemplateDataMap["order.expired"];
      return {
        subject: `Pedido ${d.orderNumber} expirado — Santa Luzia Farmácias`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} expirado`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `O prazo do seu pedido ${d.orderNumber} na unidade ${d.unitName} encerrou e ele foi marcado como expirado.`,
            "Caso ainda tenha interesse, você pode fazer um novo pedido na loja online ou falar com a unidade.",
          ],
          ctaLabel: "Ver pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.reservation_expired": {
      const d = data as EmailTemplateDataMap["order.reservation_expired"];
      return {
        subject: `Reserva do pedido ${d.orderNumber} expirada — Santa Luzia Farmácias`,
        ...renderLayout({
          title: `Reserva do pedido ${d.orderNumber} expirada`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `O prazo da reserva do seu pedido ${d.orderNumber} na unidade ${d.unitName} encerrou e os itens foram liberados de volta ao estoque.`,
            "Caso ainda deseje adquirir os itens, você pode realizar um novo pedido na loja online ou falar com a unidade.",
          ],
          ctaLabel: "Ver pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.sla_warning": {
      const d = data as EmailTemplateDataMap["order.sla_warning"];
      return {
        subject: `Aviso de confirmação: pedido ${d.orderNumber} aguardando (${d.unitName})`,
        ...renderLayout({
          title: `Pedido aguardando confirmação — ${d.orderNumber}`,
          greeting: `Equipe ${d.unitName},`,
          bodyParagraphs: [
            `O pedido ${d.orderNumber} (${d.totalBrl}) atingiu o alerta intermediário em minutos úteis na unidade ${d.unitName} e ainda aguarda confirmação.`,
            "Acesse o painel administrativo para revisar o estoque e confirmar ou ajustar o pedido dentro do prazo de SLA.",
          ],
          ctaLabel: "Abrir pedido no painel",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.sla_breach": {
      const d = data as EmailTemplateDataMap["order.sla_breach"];
      return {
        subject: `Alerta de SLA: pedido ${d.orderNumber} aguardando confirmação (${d.unitName})`,
        ...renderLayout({
          title: `SLA de confirmação estourado — ${d.orderNumber}`,
          greeting: `Gerência ${d.unitName},`,
          bodyParagraphs: [
            `O pedido ${d.orderNumber} (${d.totalBrl}) ultrapassou o prazo de SLA em minutos úteis para confirmação na unidade ${d.unitName}.`,
            "Acesse o painel administrativo para revisar o pedido e confirmar ou recusar o quanto antes.",
          ],
          ctaLabel: "Abrir pedido no painel",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.pickup_hold_paid_alert": {
      const d = data as EmailTemplateDataMap["order.pickup_hold_paid_alert"];
      return {
        subject: `Alerta: pedido pago ${d.orderNumber} excedeu o prazo de retirada (${d.unitName})`,
        ...renderLayout({
          title: `Pedido pago aguardando retirada — ${d.orderNumber}`,
          greeting: `Gerência ${d.unitName},`,
          bodyParagraphs: [
            `O pedido pago ${d.orderNumber} (${d.totalBrl}) permanece pronto para retirada há mais de ${d.pickupHoldHours} horas na unidade ${d.unitName}.`,
            "Pedidos pagos nunca são cancelados ou estornados automaticamente. Entre em contato com o cliente ou avalie a tratativa manualmente no painel.",
          ],
          ctaLabel: "Abrir pedido no painel",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.payment_divergence_alert": {
      const d = data as EmailTemplateDataMap["order.payment_divergence_alert"];
      return {
        subject: `Alerta financeiro: divergência de pagamento no pedido ${d.orderNumber} (${d.unitName})`,
        ...renderLayout({
          title: `Revisão de pagamento necessária — ${d.orderNumber}`,
          greeting: `Gerência ${d.unitName},`,
          bodyParagraphs: [
            `Foi detectada uma divergência de pagamento no pedido ${d.orderNumber} (valor do pedido: ${d.totalBrl}) na unidade ${d.unitName}.`,
            "O pedido foi sinalizado para revisão manual ou estorno pendente. Acesse o painel administrativo para verificar e tratar a ocorrência.",
          ],
          ctaLabel: "Abrir pedido no painel",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.refund_done": {
      const d = data as EmailTemplateDataMap["order.refund_done"];
      return {
        subject: `Reembolso concluído — Pedido ${d.orderNumber}`,
        ...renderLayout({
          title: `Reembolso concluído — Pedido ${d.orderNumber}`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Confirmamos que o reembolso referente ao pedido ${d.orderNumber} na unidade ${d.unitName} foi concluído.`,
            "O crédito será refletido na sua conta conforme o prazo do meio de pagamento utilizado.",
          ],
          ctaLabel: "Acompanhar pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.refund_failed_alert": {
      const d = data as EmailTemplateDataMap["order.refund_failed_alert"];
      return {
        subject: `Alerta financeiro: falha de reembolso no pedido ${d.orderNumber} (${d.unitName})`,
        ...renderLayout({
          title: `Falha ao processar reembolso — ${d.orderNumber}`,
          greeting: `Gerência ${d.unitName},`,
          bodyParagraphs: [
            `O processamento do reembolso do pedido ${d.orderNumber} (${d.totalBrl}) na unidade ${d.unitName} falhou após as tentativas automáticas.`,
            "Acesse a tela de pendências de pagamento no painel administrativo para tentar novamente ou realizar a conciliação manual.",
          ],
          ctaLabel: "Ver pendências de pagamento",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "order.cancelled": {
      const d = data as EmailTemplateDataMap["order.cancelled"];
      const reasonText = d.reasonLabel
        ? `Motivo: ${d.reasonLabel}.`
        : "O pedido foi cancelado.";
      return {
        subject: `Pedido ${d.orderNumber} cancelado — Santa Luzia Farmácias`,
        ...renderLayout({
          title: `Pedido ${d.orderNumber} cancelado`,
          greeting: `Olá, ${d.contactName}!`,
          bodyParagraphs: [
            `Confirmamos o cancelamento do pedido ${d.orderNumber} (${d.totalBrl}) na unidade ${d.unitName}.`,
            reasonText,
          ],
          ctaLabel: "Ver resumo do pedido",
          ctaUrl: actionUrl,
          footerText: d.legalFooter,
        }),
      };
    }

    case "privacy.verify_request": {
      const d = data as EmailTemplateDataMap["privacy.verify_request"];
      return {
        subject: "Confirme sua solicitação de privacidade — Santa Luzia Farmácias",
        ...renderLayout({
          title: "Confirme sua solicitação de privacidade",
          greeting: "Olá,",
          bodyParagraphs: [
            `Recebemos uma solicitação de ${d.requestTypeLabel} de dados pessoais (LGPD) associada a este endereço de e-mail.`,
            "Para confirmar sua identidade e encaminhar a solicitação à nossa equipe, clique no botão abaixo.",
          ],
          ctaLabel: "Confirmar solicitação",
          ctaUrl: actionUrl,
          footnote: `Este link é de uso único e expira em ${d.expiresInHours} horas. Se você não fez esta solicitação, ignore esta mensagem.`,
          footerText: d.legalFooter,
        }),
      };
    }

    case "privacy.request_done": {
      const d = data as EmailTemplateDataMap["privacy.request_done"];
      return {
        subject: "Solicitação de privacidade concluída — Santa Luzia Farmácias",
        ...renderLayout({
          title: "Solicitação de privacidade concluída",
          greeting: "Olá,",
          bodyParagraphs: [
            `Sua solicitação de ${d.requestTypeLabel} de dados pessoais (LGPD) foi concluída pela nossa equipe.`,
            "Por segurança, este e-mail não contém anexos nem dados pessoais.",
          ],
          ctaLabel: "Consultar Política de Privacidade",
          ctaUrl: actionUrl,
          footnote:
            "Em caso de dúvidas, entre em contato com o nosso canal de privacidade (DPO) informado na Política de Privacidade.",
          footerText: d.legalFooter,
        }),
      };
    }
  }
}
