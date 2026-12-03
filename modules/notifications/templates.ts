import { buildAppUrl } from "@/lib/url";
import type {
  EmailTemplateDataMap,
  EmailTemplateName,
  RenderedEmail,
} from "./dto";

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
}): { text: string; html: string } {
  const { title, greeting, bodyParagraphs, ctaLabel, ctaUrl, footnote } = params;

  const textLines = [
    greeting,
    "",
    ...bodyParagraphs,
    "",
    `${ctaLabel}: ${ctaUrl}`,
    ...(footnote ? ["", footnote] : []),
    "",
    "--",
    FOOTER_TEXT,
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
    `<footer style="font-size:12px;color:#6b7280;">${escapeHtml(FOOTER_TEXT)}</footer>`,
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
  }
}
