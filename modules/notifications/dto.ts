import { z } from "zod";

export const EMAIL_TEMPLATES = [
  "auth.verify_email",
  "auth.reset_password",
  "staff.invite",
  "staff.reset_password",
] as const;

export type EmailTemplateName = (typeof EMAIL_TEMPLATES)[number];

const NO_CRLF_REGEX = /^[^\r\n]+$/;

const safeSingleLineString = (maxLength: number) =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => NO_CRLF_REGEX.test(value), {
      message: "Value must not contain CR or LF characters",
    });

const safeEmailSchema = z
  .string()
  .refine((value) => NO_CRLF_REGEX.test(value), {
    message: "Email address must not contain CR or LF characters",
  })
  .pipe(z.email());

const relativePathSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      value.startsWith("/") &&
      !value.startsWith("//") &&
      !value.includes("\\") &&
      !value.includes("://") &&
      NO_CRLF_REGEX.test(value),
    { message: "actionPath must be a relative path starting with '/'" },
  );

export const authVerifyEmailDataSchema = z.object({
  name: safeSingleLineString(200),
  actionPath: relativePathSchema,
  expiresInMinutes: z.number().int().positive().optional(),
});

export const authResetPasswordDataSchema = z.object({
  name: safeSingleLineString(200),
  actionPath: relativePathSchema,
  expiresInMinutes: z.number().int().positive().optional(),
});

export const staffInviteDataSchema = z.object({
  name: safeSingleLineString(200),
  role: safeSingleLineString(100),
  actionPath: relativePathSchema,
  expiresInHours: z.number().int().positive().optional(),
});

export const staffResetPasswordDataSchema = z.object({
  name: safeSingleLineString(200),
  actionPath: relativePathSchema,
  expiresInMinutes: z.number().int().positive().optional(),
});

export type EmailTemplateDataMap = {
  "auth.verify_email": z.infer<typeof authVerifyEmailDataSchema>;
  "auth.reset_password": z.infer<typeof authResetPasswordDataSchema>;
  "staff.invite": z.infer<typeof staffInviteDataSchema>;
  "staff.reset_password": z.infer<typeof staffResetPasswordDataSchema>;
};

export const sendEmailInputSchema = z.discriminatedUnion("template", [
  z.object({
    to: safeEmailSchema,
    template: z.literal("auth.verify_email"),
    data: authVerifyEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("auth.reset_password"),
    data: authResetPasswordDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("staff.invite"),
    data: staffInviteDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("staff.reset_password"),
    data: staffResetPasswordDataSchema,
  }),
]);

export type SendEmailInput<T extends EmailTemplateName = EmailTemplateName> = {
  to: string;
  template: T;
  data: EmailTemplateDataMap[T];
};

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export interface EmailMessage extends RenderedEmail {
  to: string;
  from: string;
}

export interface SendEmailSuccess {
  messageId: string;
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<SendEmailSuccess>;
}

export interface SendEmailError {
  code: "INVALID_INPUT" | "CONFIG_ERROR" | "DELIVERY_FAILED";
  message: string;
}
