import { NextRequest, NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/lib/db/client";
import { getEnv } from "@/lib/env";

export async function GET(request: NextRequest) {
  const env = getEnv();
  const isDeep = request.nextUrl.searchParams.get("deep") === "1";

  if (!isDeep) {
    return NextResponse.json(
      {
        status: "ok" as const,
        version: env.APP_VERSION,
        commit: env.APP_COMMIT_SHA,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const dbOk = await checkDatabaseHealth(2_000);
  return NextResponse.json(
    {
      status: dbOk ? ("ok" as const) : ("degraded" as const),
      version: env.APP_VERSION,
      commit: env.APP_COMMIT_SHA,
      checks: {
        db: dbOk ? ("ok" as const) : ("down" as const),
      },
    },
    {
      status: dbOk ? 200 : 503,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
