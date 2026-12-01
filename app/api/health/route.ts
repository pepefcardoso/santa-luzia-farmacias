import { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/env";

export async function GET(request: NextRequest) {
  const env = getEnv();
  const isDeep = request.nextUrl.searchParams.get("deep") === "1";

  const payload = {
    status: "ok" as const,
    version: env.APP_VERSION,
    commit: env.APP_COMMIT_SHA,
    ...(isDeep ? { checks: { db: "not_configured" as const } } : {}),
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
