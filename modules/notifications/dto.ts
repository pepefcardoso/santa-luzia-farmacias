import { z } from "zod";

export const ORDER_EMAIL_TEMPLATE_NAMES = [
  "order.received",
  "order.staff_new",
  "order.confirmed_pay_at_store",
  "order.payment_link",
  "order.paid",
  "order.adjusted",
  "order.rejected",
  "order.ready",
  "order.out_for_delivery",
  "order.rescheduled",
  "order.expired",
  "order.reservation_expired",
  "order.cancelled",
  "order.sla_warning",
  "order.sla_breach",
  "order.pickup_hold_paid_alert",
  "order.payment_divergence_alert",
  "order.refund_done",
  "order.refund_failed_alert",
] as const;

export type OrderEmailTemplateName =
  (typeof ORDER_EMAIL_TEMPLATE_NAMES)[number];

export const PRIVACY_EMAIL_TEMPLATE_NAMES = [
  "privacy.verify_request",
  "privacy.request_done",
] as const;

export type PrivacyEmailTemplateName =
  (typeof PRIVACY_EMAIL_TEMPLATE_NAMES)[number];

export const EMAIL_TEMPLATES = [
  "auth.verify_email",
  "auth.reset_password",
  "staff.invite",
  "staff.reset_password",
  ...ORDER_EMAIL_TEMPLATE_NAMES,
  ...PRIVACY_EMAIL_TEMPLATE_NAMES,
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

export const privacyEmailJobPayloadSchema = z
  .object({
    template: z.enum(PRIVACY_EMAIL_TEMPLATE_NAMES),
    privacyRequestId: z.uuid(),
  })
  .strict();

export type PrivacyEmailJobPayload = z.infer<
  typeof privacyEmailJobPayloadSchema
>;

export const emailJobPayloadSchema = z.union([
  orderEmailJobPayloadSchema,
  privacyEmailJobPayloadSchema,
]);

export type EmailJobPayload = z.infer<typeof emailJobPayloadSchema>;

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
  fulfillmentType: z.enum(["pickup", "delivery"]).optional(),
  shippingBrl: safeSingleLineString(40).optional(),
  deliveryAddressMasked: safeSingleLineString(240).optional(),
  deliverySlotLabel: safeSingleLineString(80).optional(),
  paymentLinkDeadline: safeSingleLineString(80).optional(),
  reasonLabel: safeSingleLineString(200).optional(),
  actionPath: relativePathSchema,
  legalFooter: safeSingleLineString(400).optional(),
});

export type OrderEmailData = z.infer<typeof orderEmailDataSchema>;

/**
 * Payload for LGPD privacy request e-mails (F3a-07).
 * Strictly contains NO subject PII and NO attachments.
 */
export const privacyVerifyRequestDataSchema = z.object({
  requestTypeLabel: safeSingleLineString(60),
  actionPath: relativePathSchema,
  expiresInHours: z.number().int().positive().default(24),
  legalFooter: safeSingleLineString(400).optional(),
});

export const privacyRequestDoneDataSchema = z.object({
  requestTypeLabel: safeSingleLineString(60),
  actionPath: relativePathSchema,
  legalFooter: safeSingleLineString(400).optional(),
});

export type PrivacyVerifyRequestData = z.infer<
  typeof privacyVerifyRequestDataSchema
>;
export type PrivacyRequestDoneData = z.infer<
  typeof privacyRequestDoneDataSchema
>;

export type EmailTemplateDataMap = {
  "auth.verify_email": z.infer<typeof authVerifyEmailDataSchema>;
  "auth.reset_password": z.infer<typeof authResetPasswordDataSchema>;
  "staff.invite": z.infer<typeof staffInviteDataSchema>;
  "staff.reset_password": z.infer<typeof staffResetPasswordDataSchema>;
  "order.received": OrderEmailData;
  "order.staff_new": OrderEmailData;
  "order.confirmed_pay_at_store": OrderEmailData;
  "order.payment_link": OrderEmailData;
  "order.paid": OrderEmailData;
  "order.adjusted": OrderEmailData;
  "order.rejected": OrderEmailData;
  "order.ready": OrderEmailData;
  "order.out_for_delivery": OrderEmailData;
  "order.rescheduled": OrderEmailData;
  "order.expired": OrderEmailData;
  "order.reservation_expired": OrderEmailData;
  "order.cancelled": OrderEmailData;
  "order.sla_warning": OrderEmailData;
  "order.sla_breach": OrderEmailData;
  "order.pickup_hold_paid_alert": OrderEmailData;
  "order.payment_divergence_alert": OrderEmailData;
  "order.refund_done": OrderEmailData;
  "order.refund_failed_alert": OrderEmailData;
  "privacy.verify_request": PrivacyVerifyRequestData;
  "privacy.request_done": PrivacyRequestDoneData;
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
    template: z.literal("order.payment_link"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.paid"),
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
    template: z.literal("order.out_for_delivery"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.rescheduled"),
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
    template: z.literal("order.sla_warning"),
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
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.payment_divergence_alert"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.refund_done"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("order.refund_failed_alert"),
    data: orderEmailDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("privacy.verify_request"),
    data: privacyVerifyRequestDataSchema,
  }),
  z.object({
    to: safeEmailSchema,
    template: z.literal("privacy.request_done"),
    data: privacyRequestDoneDataSchema,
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

// ---------------------------------------------------------------------------
// Optional Staff Web Push (F3a-08)
// ---------------------------------------------------------------------------

export const ORDER_PUSH_JOB_NAME = "notifications.send_push";

export const MAX_PUSH_SUBSCRIPTIONS_PER_STAFF = 5;

const BASE64_URL_OR_STD_REGEX = /^[A-Za-z0-9+/_=-]+$/;

/**
 * Job payload for `notifications.send_push` (F3a-08).
 * Strictly contains ONLY IDs — zero PII, zero endpoints, zero keys.
 */
export const orderPushJobPayloadSchema = z
  .object({
    orderId: z.uuid(),
    unitId: z.uuid(),
  })
  .strict();

export type OrderPushJobPayload = z.infer<typeof orderPushJobPayloadSchema>;

/**
 * Validated browser PushSubscription input for `subscribePush` (F3a-08).
 * Endpoint MUST be https and within safe size limits.
 */
export const pushSubscriptionInputSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .min(1, "Endpoint da assinatura push é obrigatório.")
    .max(2048, "Endpoint da assinatura push excede o limite permitido.")
    .refine((value) => NO_CRLF_REGEX.test(value), {
      message: "Endpoint inválido.",
    })
    .refine(
      (value) => {
        try {
          const parsed = new URL(value);
          return parsed.protocol === "https:" && parsed.hostname.length > 0;
        } catch {
          return false;
        }
      },
      { message: "Endpoint da assinatura push deve usar HTTPS." },
    ),
  keys: z.object({
    p256dh: z
      .string()
      .trim()
      .min(16, "Chave p256dh inválida.")
      .max(512, "Chave p256dh excede o limite permitido.")
      .refine((value) => BASE64_URL_OR_STD_REGEX.test(value), {
        message: "Chave p256dh em formato inválido.",
      }),
    auth: z
      .string()
      .trim()
      .min(8, "Chave auth inválida.")
      .max(256, "Chave auth excede o limite permitido.")
      .refine((value) => BASE64_URL_OR_STD_REGEX.test(value), {
        message: "Chave auth em formato inválido.",
      }),
  }),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInputSchema>;

export const unsubscribePushInputSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine(
      (value) => {
        try {
          const parsed = new URL(value);
          return parsed.protocol === "https:";
        } catch {
          return false;
        }
      },
      { message: "Endpoint inválido." },
    )
    .optional(),
});

export type UnsubscribePushInput = z.infer<typeof unsubscribePushInputSchema>;

/**
 * Exact shape sent over Web Push to the service worker (F3a-08 AC-2).
 * Strictly contains ONLY "Novo pedido <número>", unit name, and `/admin/pedidos` URL.
 * Zero customer name, email, phone, items, or order total.
 */
export const pushNotificationPayloadSchema = z
  .object({
    title: safeSingleLineString(80),
    body: safeSingleLineString(160),
    url: z.literal("/admin/pedidos"),
  })
  .strict();

export type PushNotificationPayload = z.infer<
  typeof pushNotificationPayloadSchema
>;

/**
 * Pure builder for the new-order push notification payload (F3a-08 AC-2).
 * Guarantees no PII, order total, or item details can ever enter the payload.
 */
export function buildNewOrderPushPayload(input: {
  orderNumber: string;
  unitName: string;
}): PushNotificationPayload {
  const cleanOrderNumber = input.orderNumber.replace(/[\r\n]+/g, " ").trim();
  const cleanUnitName = input.unitName.replace(/[\r\n]+/g, " ").trim();
  return pushNotificationPayloadSchema.parse({
    title: `Novo pedido ${cleanOrderNumber}`,
    body: cleanUnitName,
    url: "/admin/pedidos",
  });
}

/**
 * Pure eviction helper enforcing the per-staff subscription limit (default 5):
 * given existing subscriptions ordered newest-first or arbitrary order, returns
 * the IDs of the oldest rows to delete so at most `maxCount` remain.
 */
export function selectSubscriptionsToEvict(
  subscriptions: ReadonlyArray<{ id: string; createdAt: Date }>,
  maxCount: number = MAX_PUSH_SUBSCRIPTIONS_PER_STAFF,
): string[] {
  if (subscriptions.length <= maxCount) {
    return [];
  }
  const sortedOldestFirst = [...subscriptions].sort((a, b) => {
    const diff = a.createdAt.getTime() - b.createdAt.getTime();
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
  const excessCount = subscriptions.length - maxCount;
  return sortedOldestFirst.slice(0, excessCount).map((s) => s.id);
}

export interface StaffPushStatusDto {
  configured: boolean;
  vapidPublicKey: string | null;
  activeSubscriptionsCount: number;
  maxSubscriptions: number;
}
