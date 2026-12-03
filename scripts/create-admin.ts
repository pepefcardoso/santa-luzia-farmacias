import { and, eq } from "drizzle-orm";
import { recordAudit } from "@/lib/db/audit";
import { closePool, getDb } from "@/lib/db/client";
import type { AppDatabase } from "@/lib/db/types";
import { isErr } from "@/lib/result";
import { createBootstrapAdminInvitation } from "@/modules/identity/staff-commands";
import { staffUser } from "@/modules/identity/schema";

export interface CreateAdminOptions {
  email: string;
  force?: boolean;
  db?: AppDatabase;
  baseUrl?: string;
  secret?: string;
}

export interface CreateAdminResult {
  inviteUrl: string;
  invitationId: string;
  token: string;
}

/**
 * Bootstraps the first admin invitation using the runtime `app` role (F1-04 AC-9).
 * Refuses if an active admin already exists unless `force: true` (recorded in audit_log).
 */
export async function createAdminInvitation(
  options: CreateAdminOptions,
): Promise<CreateAdminResult> {
  const db = options.db ?? getDb();

  const existingAdmins = await db
    .select({ id: staffUser.id })
    .from(staffUser)
    .where(and(eq(staffUser.role, "admin"), eq(staffUser.active, true)))
    .limit(1);

  if (existingAdmins.length > 0 && !options.force) {
    throw new Error(
      "An active admin already exists. Pass --force to create an additional admin invitation.",
    );
  }

  if (existingAdmins.length > 0 && options.force) {
    await recordAudit(db, {
      actor: { id: "cli:create-admin", role: "system" },
      action: "staff.create_admin_forced",
      entityType: "staff_invitation",
      entityId: null,
      payload: { reason: "cli_force_flag" },
    });
  }

  const result = await createBootstrapAdminInvitation(
    {
      email: options.email,
      role: "admin",
      unitIds: [],
      invitedBy: "cli:create-admin",
    },
    {
      db,
      skipEmail: true,
      baseUrl: options.baseUrl,
      secret: options.secret,
    },
  );

  if (isErr(result)) {
    throw new Error(result.error.message);
  }

  return {
    inviteUrl: result.value.inviteUrl,
    invitationId: result.value.invitationId,
    token: result.value.token,
  };
}

function parseCliArgs(argv: string[]): { email: string; force: boolean } {
  let email = "";
  let force = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--email" && argv[i + 1]) {
      email = argv[i + 1]!;
      i++;
    } else if (arg?.startsWith("--email=")) {
      email = arg.slice("--email=".length);
    } else if (arg === "--force") {
      force = true;
    }
  }

  if (!email) {
    throw new Error(
      "Usage: tsx scripts/create-admin.ts --email <admin-email> [--force]",
    );
  }

  return { email, force };
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("create-admin.ts");

if (isDirectRun) {
  const args = parseCliArgs(process.argv.slice(2));
  createAdminInvitation({
    email: args.email,
    force: args.force,
  })
    .then((res) => {
      // Print invite link ONCE to stdout
      console.log(res.inviteUrl);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    })
    .finally(() => {
      void closePool();
    });
}
