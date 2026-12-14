import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { EnvValidationError } from "@/lib/env";
import { createLogger } from "@/lib/logger";
import { isErr, isOk } from "@/lib/result";
import { buildAppUrl } from "@/lib/url";
import { sendEmail } from "./commands";
import { ORDER_EMAIL_TEMPLATE_NAMES } from "./dto";
import { parseMailEnv } from "./env";
import { isMailConfigured } from "./queries";
import { renderEmailTemplate } from "./templates";
import {
  buildSmtpTransportOptions,
  type EmailTransport,
  MemoryTransport,
} from "./transport";

describe("F1-02: transactional email (transport, templates, env)", () => {
  it("F1-02 AC-1: delivers rendered message (subject, text, HTML) via MemoryTransport", async () => {
    const transport = new MemoryTransport();
    const baseUrl = "https://santaluziafarmacias.com.br";

    const result = await sendEmail(
      {
        to: "cliente.teste@example.test",
        template: "auth.verify_email",
        data: {
          name: "Maria Silva",
          actionPath: "/conta/verificar-email?token=tok-123",
          expiresInMinutes: 30,
        },
      },
      {
        transport,
        from: "Santa Luzia <nao-responda@example.test>",
        baseUrl,
      },
    );

    expect(isOk(result)).toBe(true);
    expect(transport.sent).toHaveLength(1);

    const msg = transport.sent[0]!;
    expect(msg.to).toBe("cliente.teste@example.test");
    expect(msg.from).toBe("Santa Luzia <nao-responda@example.test>");
    expect(msg.subject).toContain("Confirme seu e-mail");
    expect(msg.text).toContain("Olá, Maria Silva!");
    expect(msg.text).toContain(
      "https://santaluziafarmacias.com.br/conta/verificar-email?token=tok-123",
    );
    expect(msg.text).toContain("Farmácias Santa Luzia — Tubarão/SC");
    expect(msg.html).toContain("Olá, Maria Silva!");
    expect(msg.html).toContain(
      'href="https://santaluziafarmacias.com.br/conta/verificar-email?token=tok-123"',
    );
    expect(msg.html).toContain("Farmácias Santa Luzia — Tubarão/SC");
  });

  it("F1-02 AC-1: renders all 4 auth templates with buildAppUrl links", () => {
    const baseUrl = "https://loja.example.test";

    const verify = renderEmailTemplate(
      "auth.verify_email",
      { name: "Ana", actionPath: "/conta/verificar?t=1" },
      { baseUrl },
    );
    const reset = renderEmailTemplate(
      "auth.reset_password",
      { name: "Ana", actionPath: "/conta/redefinir?t=2" },
      { baseUrl },
    );
    const invite = renderEmailTemplate(
      "staff.invite",
      { name: "João", role: "Atendente", actionPath: "/admin/convite?t=3" },
      { baseUrl },
    );
    const staffReset = renderEmailTemplate(
      "staff.reset_password",
      { name: "João", actionPath: "/admin/redefinir?t=4" },
      { baseUrl },
    );

    expect(verify.html).toContain("https://loja.example.test/conta/verificar?t=1");
    expect(reset.html).toContain("https://loja.example.test/conta/redefinir?t=2");
    expect(invite.html).toContain("https://loja.example.test/admin/convite?t=3");
    expect(invite.text).toContain("Atendente");
    expect(staffReset.html).toContain(
      "https://loja.example.test/admin/redefinir?t=4",
    );
  });

  it("F1-02 AC-2: escapes HTML metacharacters in template variables", () => {
    const xssPayload = "<script>alert(1)</script>";
    const rendered = renderEmailTemplate(
      "auth.verify_email",
      {
        name: xssPayload,
        actionPath: "/conta/verificar-email?token=safe",
      },
      { baseUrl: "https://loja.example.test" },
    );

    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("F1-02 AC-4: returns err on SMTP failure and never logs recipient email (raw, lowercased, or encoded)", async () => {
    const recipient = "Destinatario.Sigiloso@Example.Test";
    const logLines: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(chunk.toString("utf8"));
        callback();
      },
    });
    const testLogger = createLogger({ level: "info", destination });

    const failingTransport: EmailTransport = {
      async send() {
        const error = new Error(
          `550 5.1.1 User unknown for ${recipient} (${encodeURIComponent(recipient)})`,
        ) as Error & {
          code?: string;
          response?: string;
          rejected?: string[];
          envelope?: { from: string; to: string[] };
        };
        error.code = "EENVELOPE";
        error.response = `550 5.1.1 <${recipient}>: Recipient address rejected`;
        error.rejected = [recipient];
        error.envelope = {
          from: "nao-responda@example.test",
          to: [recipient],
        };
        throw error;
      },
    };

    const result = await sendEmail(
      {
        to: recipient,
        template: "auth.reset_password",
        data: {
          name: "Cliente Teste",
          actionPath: "/conta/redefinir?token=abc",
        },
      },
      {
        transport: failingTransport,
        from: "Santa Luzia <nao-responda@example.test>",
        baseUrl: "https://loja.example.test",
        logger: testLogger,
      },
    );

    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.code).toBe("DELIVERY_FAILED");
    }

    expect(logLines.length).toBeGreaterThan(0);
    for (const line of logLines) {
      const lower = line.toLowerCase();
      expect(line).not.toContain(recipient);
      expect(lower).not.toContain(recipient.toLowerCase());
      expect(lower).not.toContain(encodeURIComponent(recipient).toLowerCase());
    }
    expect(logLines.join("\n")).toContain("auth.reset_password");
    expect(logLines.join("\n")).toContain("EENVELOPE");
  });

  it("F1-02 AC-5: rejects MAIL_TRANSPORT=memory in NODE_ENV=production", () => {
    expect(() =>
      parseMailEnv({
        NODE_ENV: "production",
        MAIL_TRANSPORT: "memory",
      }),
    ).toThrow(EnvValidationError);

    expect(() =>
      parseMailEnv({
        NODE_ENV: "production",
        MAIL_TRANSPORT: "smtp",
      }),
    ).toThrow(EnvValidationError);

    const prodConfig = parseMailEnv({
      NODE_ENV: "production",
      MAIL_TRANSPORT: "smtp",
      SMTP_HOST: "smtp.example.test",
      SMTP_PORT: "587",
      SMTP_SECURE: "true",
      SMTP_USER: "user",
      SMTP_PASS: "pass",
      MAIL_FROM: "Santa Luzia <nao-responda@example.test>",
    });
    expect(prodConfig.transport).toBe("smtp");
    expect(prodConfig.smtpHost).toBe("smtp.example.test");
    expect(prodConfig.smtpPort).toBe(587);
    expect(prodConfig.smtpSecure).toBe(true);

    const devMemory = parseMailEnv({
      NODE_ENV: "development",
      MAIL_TRANSPORT: "memory",
    });
    expect(devMemory.transport).toBe("memory");
  });

  it("rejects CR/LF header injection in recipient email and template fields", async () => {
    const transport = new MemoryTransport();

    const injectedTo = await sendEmail(
      {
        to: "a@b.com\r\nBcc: x@y.com",
        template: "auth.verify_email",
        data: {
          name: "Maria",
          actionPath: "/conta/verificar?t=1",
        },
      },
      {
        transport,
        from: "Santa Luzia <nao-responda@example.test>",
        baseUrl: "https://loja.example.test",
      },
    );
    expect(isErr(injectedTo)).toBe(true);
    if (isErr(injectedTo)) {
      expect(injectedTo.error.code).toBe("INVALID_INPUT");
    }

    const injectedName = await sendEmail(
      {
        to: "cliente@example.test",
        template: "auth.verify_email",
        data: {
          name: "Maria\r\nBcc: x@y.com",
          actionPath: "/conta/verificar?t=1",
        },
      },
      {
        transport,
        from: "Santa Luzia <nao-responda@example.test>",
        baseUrl: "https://loja.example.test",
      },
    );
    expect(isErr(injectedName)).toBe(true);
    expect(transport.sent).toHaveLength(0);
  });

  it("never throws from sendEmail on template/URL or sender configuration errors", async () => {
    const transport = new MemoryTransport();

    const badBaseUrl = await sendEmail(
      {
        to: "cliente@example.test",
        template: "auth.verify_email",
        data: {
          name: "Maria",
          actionPath: "/conta/verificar?t=1",
        },
      },
      {
        transport,
        from: "Santa Luzia <nao-responda@example.test>",
        baseUrl: "not-a-valid-url",
      },
    );
    expect(isErr(badBaseUrl)).toBe(true);
    if (isErr(badBaseUrl)) {
      expect(badBaseUrl.error.code).toBe("INVALID_INPUT");
    }

    const badFrom = await sendEmail(
      {
        to: "cliente@example.test",
        template: "auth.verify_email",
        data: {
          name: "Maria",
          actionPath: "/conta/verificar?t=1",
        },
      },
      {
        transport,
        from: "bad\r\nheader@example.test",
        baseUrl: "https://loja.example.test",
      },
    );
    expect(isErr(badFrom)).toBe(true);
    if (isErr(badFrom)) {
      expect(badFrom.error.code).toBe("CONFIG_ERROR");
    }
  });

  it("configures SMTP timeouts <= 10s and requireTLS for non-local hosts", () => {
    const remoteStartTls = buildSmtpTransportOptions({
      smtpHost: "smtp.resend.com",
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: "resend",
      smtpPass: "key",
    });
    expect(remoteStartTls.connectionTimeout).toBeLessThanOrEqual(10_000);
    expect(remoteStartTls.greetingTimeout).toBeLessThanOrEqual(10_000);
    expect(remoteStartTls.socketTimeout).toBeLessThanOrEqual(10_000);
    expect(remoteStartTls.requireTLS).toBe(true);

    const localMailpit = buildSmtpTransportOptions({
      smtpHost: "127.0.0.1",
      smtpPort: 1025,
      smtpSecure: false,
    });
    expect(localMailpit.requireTLS).toBe(false);
    expect(localMailpit.connectionTimeout).toBeLessThanOrEqual(10_000);
    expect(localMailpit.greetingTimeout).toBeLessThanOrEqual(10_000);
    expect(localMailpit.socketTimeout).toBeLessThanOrEqual(10_000);
  });

  it("buildAppUrl rejects //, javascript:, backslashes, and cross-origin hosts", () => {
    const baseUrl = "https://loja.example.test";
    expect(() => buildAppUrl("//evil.example/steal", { baseUrl })).toThrow();
    expect(() => buildAppUrl("javascript:alert(1)", { baseUrl })).toThrow();
    expect(() =>
      buildAppUrl("https://other.example/steal", { baseUrl }),
    ).toThrow();
    expect(() => buildAppUrl("/\\evil.example/steal", { baseUrl })).toThrow();
    expect(() => buildAppUrl("conta/verificar", { baseUrl })).toThrow();
    expect(
      buildAppUrl("/conta/verificar", {
        baseUrl,
        searchParams: { token: "abc" },
      }),
    ).toBe("https://loja.example.test/conta/verificar?token=abc");
  });

  it("F2-08: isMailConfigured checks SMTP env vars without sending", () => {
    expect(
      isMailConfigured({
        NODE_ENV: "production",
        MAIL_TRANSPORT: "smtp",
        SMTP_HOST: "smtp.example.test",
        SMTP_PORT: "587",
        SMTP_SECURE: "true",
        MAIL_FROM: "Santa Luzia <nao-responda@santaluzia.test>",
      }),
    ).toBe(true);

    expect(
      isMailConfigured({
        NODE_ENV: "development",
        MAIL_TRANSPORT: "memory",
      }),
    ).toBe(false);

    expect(
      isMailConfigured({
        NODE_ENV: "development",
        MAIL_TRANSPORT: "smtp",
      }),
    ).toBe(false);
  });

  it("F3a-02 AC-7: every order email template escapes HTML, includes order number & link, uses legal footer, and has no product names", () => {
    const maliciousName = '<script>alert("xss")</script> Maria';
    const fakeToken = "A".repeat(43);

    for (const template of ORDER_EMAIL_TEMPLATE_NAMES) {
      const actionPath =
        template === "order.staff_new" ||
        template === "order.sla_warning" ||
        template === "order.sla_breach" ||
        template === "order.pickup_hold_paid_alert"
          ? "/admin/pedidos/SL-000042"
          : `/acesso/${fakeToken}`;

      const rendered = renderEmailTemplate(
        template,
        {
          contactName: maliciousName,
          orderNumber: "SL-000042",
          totalBrl: "R$\u00a050,00",
          unitName: "Unidade KM 60",
          unitPhone: "(48) 3622-0000",
          pickupHoldHours: 120,
          reasonLabel: "Indisponibilidade de estoque na unidade",
          actionPath,
          legalFooter: "Santa Luzia Ltda · CNPJ 11.222.333/0001-81 · Tubarão/SC",
        },
        { baseUrl: "https://loja.example.test" },
      );

      expect(rendered.html).not.toContain("<script>");
      expect(rendered.html).toContain("SL-000042");
      expect(rendered.text).toContain("SL-000042");
      expect(rendered.html).toContain(actionPath);
      expect(rendered.html).toContain("11.222.333/0001-81");
      if (template === "order.sla_warning") {
        expect(rendered.subject).toContain("Aviso de confirmação");
        expect(rendered.text).not.toMatch(/estourado/i);
      }
    }
  });

  it("F3d-04 AC-6: order.out_for_delivery and order.rescheduled include masked address and slot without product names or internal notes", () => {
    const fakeToken = "B".repeat(43);
    const sharedData = {
      contactName: "Ana Paula",
      orderNumber: "SL-000777",
      totalBrl: "R$\u00a089,90",
      unitName: "Unidade KM 60",
      unitPhone: "(48) 3622-0000",
      pickupHoldHours: 120,
      fulfillmentType: "delivery" as const,
      shippingBrl: "R$\u00a08,00",
      deliveryAddressMasked: "Rua das Palmeiras — Centro, Tubarão/SC",
      deliverySlotLabel: "10/12/2026, 14:00–16:00",
      actionPath: `/acesso/${fakeToken}`,
      legalFooter: "Santa Luzia Ltda · CNPJ 11.222.333/0001-81 · Tubarão/SC",
    };

    for (const template of [
      "order.out_for_delivery",
      "order.rescheduled",
    ] as const) {
      const rendered = renderEmailTemplate(template, sharedData, {
        baseUrl: "https://loja.example.test",
      });

      expect(rendered.subject).toContain("SL-000777");
      expect(rendered.text).toContain("10/12/2026, 14:00–16:00");
      expect(rendered.text).toContain("Rua das Palmeiras — Centro, Tubarão/SC");
      expect(rendered.text).toContain(`/acesso/${fakeToken}`);
      expect(rendered.html).toContain("10/12/2026, 14:00–16:00");
      expect(rendered.html).toContain("Rua das Palmeiras — Centro, Tubarão/SC");
      expect(rendered.html).not.toContain("Motoboy");
      expect(rendered.text).not.toContain("Motoboy");
      expect(rendered.html).not.toContain("Shampoo");
      expect(rendered.text).not.toContain("Shampoo");
    }
  });
});
