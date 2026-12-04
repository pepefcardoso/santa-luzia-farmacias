import { z } from "zod";

const NO_CRLF = /^[^\r\n]+$/;

const checkboxBoolean = z.preprocess((v) => {
  if (v === true || v === "true" || v === "on" || v === "1") return true;
  return false;
}, z.boolean());

export const customerSignUpSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe seu nome completo.")
    .max(120, "Nome muito longo.")
    .refine((v) => NO_CRLF.test(v), "Nome inválido."),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => NO_CRLF.test(v), "E-mail inválido.")
    .pipe(z.email("Informe um e-mail válido.")),
  password: z
    .string()
    .min(10, "A senha deve ter pelo menos 10 caracteres.")
    .max(128, "Senha muito longa."),
  phone: z
    .string()
    .trim()
    .max(30, "Telefone muito longo.")
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  acceptTerms: checkboxBoolean.refine(
    (v) => v === true,
    "Você precisa aceitar os Termos de Uso e a Política de Privacidade.",
  ),
  marketingEmail: checkboxBoolean.default(false),
});

export const customerSignInSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => NO_CRLF.test(v), "E-mail inválido.")
    .pipe(z.email("Informe um e-mail válido.")),
  password: z.string().min(1, "Informe sua senha.").max(128, "Senha inválida."),
});

export const customerForgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => NO_CRLF.test(v), "E-mail inválido.")
    .pipe(z.email("Informe um e-mail válido.")),
});

export const customerResetPasswordSchema = z.object({
  token: z.string().trim().min(1, "Token inválido ou ausente."),
  newPassword: z
    .string()
    .min(10, "A nova senha deve ter pelo menos 10 caracteres.")
    .max(128, "Senha muito longa."),
});

export const customerVerifyEmailSchema = z.object({
  token: z.string().trim().min(1, "Link de verificação inválido."),
});

export type CustomerSignUpInput = z.infer<typeof customerSignUpSchema>;
export type CustomerSignInInput = z.infer<typeof customerSignInSchema>;
export type CustomerForgotPasswordInput = z.infer<
  typeof customerForgotPasswordSchema
>;
export type CustomerResetPasswordInput = z.infer<
  typeof customerResetPasswordSchema
>;
export type CustomerVerifyEmailInput = z.infer<
  typeof customerVerifyEmailSchema
>;

export interface CustomerActor {
  readonly realm: "customer";
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

export type CustomerFieldErrors = Record<string, string[]>;

export interface CustomerAuthError {
  code:
    | "INVALID_INPUT"
    | "INVALID_CREDENTIALS"
    | "EMAIL_NOT_VERIFIED"
    | "INVALID_TOKEN"
    | "INTERNAL_ERROR";
  message: string;
  fieldErrors?: CustomerFieldErrors;
}

export const NORMALIZED_SIGNUP_MESSAGE =
  "Se os dados estiverem corretos, enviaremos um link de confirmação para o seu e-mail.";

export const NORMALIZED_FORGOT_PASSWORD_MESSAGE =
  "Se existir uma conta com este e-mail, enviaremos instruções para redefinir sua senha.";

// ---------------------------------------------------------------------------
// Staff Realm DTOs & Schemas (F1-04)
// ---------------------------------------------------------------------------

export const STAFF_ROLES = [
  "attendant",
  "pharmacist",
  "manager",
  "admin",
] as const;

export type StaffRoleDto = (typeof STAFF_ROLES)[number];

export const staffSignInSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => NO_CRLF.test(v), "E-mail inválido.")
    .pipe(z.email("Informe um e-mail válido.")),
  password: z.string().min(1, "Informe sua senha.").max(128, "Senha inválida."),
});

export const staffAcceptInviteSchema = z.object({
  token: z.string().trim().min(1, "Convite inválido."),
  name: z
    .string()
    .trim()
    .min(2, "Informe seu nome completo.")
    .max(120, "Nome muito longo.")
    .refine((v) => NO_CRLF.test(v), "Nome inválido."),
  password: z
    .string()
    .min(12, "A senha da equipe deve ter pelo menos 12 caracteres.")
    .max(128, "Senha muito longa."),
});

export const createStaffInvitationSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => NO_CRLF.test(v), "E-mail inválido.")
    .pipe(z.email("Informe um e-mail válido.")),
  role: z.enum(STAFF_ROLES),
  unitIds: z.array(z.uuid()).default([]),
  invitedBy: z.string().min(1).nullable().optional(),
});

export const staffTotpCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Informe o código de 6 dígitos do autenticador."),
});

export const staffBackupCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(6, "Informe um código de recuperação válido.")
    .max(32, "Código inválido."),
});

export const staffStartTotpSchema = z.object({
  password: z.string().min(1, "Informe sua senha atual.").max(128),
});

export const staffForgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .refine((v) => NO_CRLF.test(v), "E-mail inválido.")
    .pipe(z.email("Informe um e-mail válido.")),
});

export const staffResetPasswordSchema = z.object({
  token: z.string().trim().min(1, "Token inválido ou ausente."),
  newPassword: z
    .string()
    .min(12, "A nova senha da equipe deve ter pelo menos 12 caracteres.")
    .max(128, "Senha muito longa."),
});

export interface StaffActor {
  readonly realm: "staff";
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: StaffRoleDto;
  readonly unitIds: readonly string[];
  readonly isAdmin: boolean;
}

export type StaffSessionState =
  | { readonly status: "unauthenticated" }
  | {
      readonly status: "needs_2fa_enrollment";
      readonly user: {
        readonly id: string;
        readonly name: string;
        readonly email: string;
        readonly role: StaffRoleDto;
      };
    }
  | {
      readonly status: "authenticated";
      readonly actor: StaffActor;
    };

export interface StaffAuthError {
  code:
    | "INVALID_INPUT"
    | "INVALID_CREDENTIALS"
    | "LOCKED_OUT"
    | "INVALID_INVITATION"
    | "INVALID_TOKEN"
    | "INVALID_2FA_CODE"
    | "UNAUTHORIZED"
    | "INTERNAL_ERROR";
  message: string;
  fieldErrors?: CustomerFieldErrors;
}

export const GENERIC_STAFF_LOGIN_ERROR =
  "Não foi possível entrar. Verifique suas credenciais ou aguarde alguns minutos.";

export const GENERIC_INVITATION_ERROR =
  "Este convite é inválido, expirou ou já foi utilizado.";

// ---------------------------------------------------------------------------
// Staff Management & Self-Service DTOs (F1-07)
// ---------------------------------------------------------------------------

export const updateStaffRoleAndUnitsSchema = z.object({
  staffId: z.string().min(1),
  role: z.enum(STAFF_ROLES),
  unitIds: z.array(z.uuid()).default([]),
});

export const staffIdSchema = z.object({
  staffId: z.string().min(1),
});

export const invitationIdSchema = z.object({
  invitationId: z.uuid(),
});

export const changeOwnStaffPasswordSchema = z.object({
  currentPassword: z.string().min(1, "Informe sua senha atual.").max(128),
  newPassword: z
    .string()
    .min(12, "A nova senha deve ter pelo menos 12 caracteres.")
    .max(128),
});

export const regenerateBackupCodesSchema = z.object({
  currentPassword: z.string().min(1, "Informe sua senha atual.").max(128),
});

export const selectAdminUnitSchema = z.object({
  unitId: z.union([z.literal("all"), z.uuid()]),
});

export interface StaffTeamMemberDto {
  id: string;
  name: string;
  emailMasked: string;
  role: StaffRoleDto;
  active: boolean;
  twoFactorEnabled: boolean;
  unitIds: string[];
  createdAt: string;
}

export interface StaffPendingInvitationDto {
  id: string;
  emailMasked: string;
  role: StaffRoleDto;
  unitIds: string[];
  expiresAt: string;
  createdAt: string;
}

export interface StaffTeamListDto {
  members: StaffTeamMemberDto[];
  invitations: StaffPendingInvitationDto[];
}

export interface ActiveAdminUnitDto {
  units: Array<{ id: string; slug: string; name: string; shortName: string }>;
  activeUnitId: string | null;
  canViewAllUnits: boolean;
}

export function maskEmailForList(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  if (!domain) return "***";
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

// ---------------------------------------------------------------------------
// Customer Profile, Sessions & Addresses DTOs (F1-08)
// ---------------------------------------------------------------------------

export const customerProfileUpdateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Informe seu nome completo.")
    .max(120, "Nome muito longo.")
    .refine((v) => NO_CRLF.test(v), "Nome inválido."),
  phone: z
    .string()
    .trim()
    .max(30, "Telefone muito longo.")
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const customerChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Informe sua senha atual.").max(128),
  newPassword: z
    .string()
    .min(10, "A nova senha deve ter pelo menos 10 caracteres.")
    .max(128),
});

export const customerSessionIdSchema = z.object({
  sessionId: z.string().min(1),
});

const cepSchema = z
  .string()
  .trim()
  .regex(/^\d{5}-?\d{3}$/, "Informe um CEP válido (ex.: 88701-000).")
  .transform((v) => v.replace(/\D/g, ""));

export const customerAddressCreateSchema = z.object({
  label: z.string().trim().min(1, "Informe um rótulo (ex.: Casa).").max(40),
  cep: cepSchema,
  street: z.string().trim().min(2, "Informe o logradouro.").max(160),
  number: z.string().trim().min(1, "Informe o número.").max(20),
  complement: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  neighborhood: z.string().trim().min(2, "Informe o bairro.").max(80),
  city: z.string().trim().min(2, "Informe a cidade.").max(80).default("Tubarão"),
  reference: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  isDefault: checkboxBoolean.default(false),
});

export const customerAddressUpdateSchema = customerAddressCreateSchema.extend({
  addressId: z.uuid(),
});

export const customerAddressIdSchema = z.object({
  addressId: z.uuid(),
});

export interface CustomerAddressDto {
  id: string;
  label: string;
  cep: string;
  street: string;
  number: string;
  complement: string | null;
  neighborhood: string;
  city: string;
  reference: string | null;
  isDefault: boolean;
}

export interface CustomerSessionSummaryDto {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string | null;
  isCurrent: boolean;
}
