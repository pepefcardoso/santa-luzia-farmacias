import { NextRequest, NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { getJobsHealthStatus } from "@/modules/jobs/queries";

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
  let jobsStatus: "ok" | "degraded" = dbOk ? "ok" : "degraded";
  if (dbOk) {
    try {
      const jobsHealth = await getJobsHealthStatus();
      jobsStatus = jobsHealth.status;
    } catch {
      jobsStatus = "degraded";
    }
  }

  const overallStatus =
    dbOk && jobsStatus === "ok" ? ("ok" as const) : ("degraded" as const);

  // F3-00 AC-11: degraded jobs NEVER cause a 503; only DB down returns 503.
  return NextResponse.json(
    {
      status: overallStatus,
      version: env.APP_VERSION,
      commit: env.APP_COMMIT_SHA,
      checks: {
        db: dbOk ? ("ok" as const) : ("down" as const),
        jobs: jobsStatus,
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
