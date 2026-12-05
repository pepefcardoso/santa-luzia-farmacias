import { z } from "zod";

export const ORDER_EMAIL_TEMPLATE_NAMES = [
  "order.received",
  "order.staff_new",
  "order.confirmed_pay_at_store",
  "order.adjusted",
  "order.rejected",
  "order.ready",
  "order.expired",
  "order.reservation_expired",
  "order.cancelled",
  "order.sla_breach",
  "order.pickup_hold_paid_alert",
] as const;

export type OrderEmailTemplateName =
  (typeof ORDER_EMAIL_TEMPLATE_NAMES)[number];

export const EMAIL_TEMPLATES = [
  "auth.verify_email",
  "auth.reset_password",
  "staff.invite",
  "staff.reset_password",
  ...ORDER_EMAIL_TEMPLATE_NAMES,
] as const;

export type EmailTemplateName = (typeof EMAIL_TEMPLATES)[number];

export const ORDER_EMAIL_JOB_NAME = "notifications.send_email";

export const orderEmailJobPayloadSchema = z
  .object({
    template: z.enum(ORDER_EMAIL_TEMPLATE_NAMES),
    orderId: z.uuid(),
    revision: z.number().int().min(0).default(0),
  })
  .strict();

export type OrderEmailJobPayload = z.infer<typeof orderEmailJobPayloadSchema>;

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

/**
 * Shared payload schema for order e-mail templates (F3a-02 AC-7).
 * Strictly contains NO product names and NO free-text notes (only standardized `reasonLabel`).
 */
export const orderEmailDataSchema = z.object({
  contactName: safeSingleLineString(200),
  orderNumber: safeSingleLineString(32),
  totalBrl: safeSingleLineString(40),
  unitName: safeSingleLineString(160),
  unitPhone: z.string().max(40).default(""),
  pickupHoldHours: z.number().int().positive(),
  reasonLabel: safeSingleLineString(200).optional(),
  actionPath: relativePathSchema,
  legalFooter: safeSingleLineString(400).optional(),
});

export type OrderEmailData = z.infer<typeof orderEmailDataSchema>;

export type EmailTemplateDataMap = {
  "auth.verify_email": z.infer<typeof authVerifyEmailDataSchema>;
  "auth.reset_password": z.infer<typeof authResetPasswordDataSchema>;
  "staff.invite": z.infer<typeof staffInviteDataSchema>;
  "staff.reset_password": z.infer<typeof staffResetPasswordDataSchema>;
  "order.received": OrderEmailData;
  "order.staff_new": OrderEmailData;
  "order.confirmed_pay_at_store": OrderEmailData;
  "order.adjusted": OrderEmailData;
  "order.rejected": OrderEmailData;
  "order.ready": OrderEmailData;
  "order.expired": OrderEmailData;
  "order.reservation_expired": OrderEmailData;
  "order.cancelled": OrderEmailData;
  "order.sla_breach": OrderEmailData;
  "order.pickup_hold_paid_alert": OrderEmailData;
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
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.received"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.staff_new"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.confirmed_pay_at_store"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.adjusted"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.rejected"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.ready"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.expired"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.reservation_expired"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.cancelled"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.sla_breach"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.pickup_hold_paid_alert"),
    data: orderEmailDataSchema,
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
