import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { getEnv } from "@/lib/env";

const STRICT_MEDIA_PATH_REGEX =
  /^[0-9a-f]{2}\/[0-9a-f]{64}-(320|640|1200)\.webp$/;

function notFoundResponse(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

function deriveEtag(joinedPath: string): string {
  // joinedPath is `{2 hex}/{64 hex}-{width}.webp` -> ETag is `"<hash>-<width>"`
  const slashIdx = joinedPath.indexOf("/");
  const fileName = joinedPath.slice(slashIdx + 1);
  const stem = fileName.slice(0, -".webp".length);
  return `"${stem}"`;
}

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(etag);
}

export async function handleMediaRequest(
  request: Request,
  segments: readonly string[],
  options?: { uploadsDir?: string },
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: {
        Allow: "GET, HEAD",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Must be exactly 2 segments: `<2-hex-shard>/<64-hex-hash>-<width>.webp`
  if (segments.length !== 2) {
    return notFoundResponse();
  }

  for (const seg of segments) {
    if (
      seg.includes("..") ||
      seg.includes("/") ||
      seg.includes("\\") ||
      seg.includes("\0")
    ) {
      return notFoundResponse();
    }
  }

  const joined = `${segments[0]}/${segments[1]}`;
  if (!STRICT_MEDIA_PATH_REGEX.test(joined)) {
    return notFoundResponse();
  }

  const uploadsRoot = resolve(options?.uploadsDir ?? getEnv().UPLOADS_DIR);
  const fullPath = resolve(join(uploadsRoot, segments[0]!, segments[1]!));

  // Defense-in-depth containment check against path traversal
  if (!fullPath.startsWith(uploadsRoot + sep)) {
    return notFoundResponse();
  }

  let fileStat;
  try {
    fileStat = await stat(fullPath);
    if (!fileStat.isFile()) {
      return notFoundResponse();
    }
  } catch {
    return notFoundResponse();
  }

  const etag = deriveEtag(joined);
  const cacheControl = "public, max-age=31536000, immutable";
  const baseHeaders: Record<string, string> = {
    "Content-Type": "image/webp",
    "Content-Length": String(fileStat.size),
    "Cache-Control": cacheControl,
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  };

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        "Cache-Control": cacheControl,
        ETag: etag,
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (method === "HEAD") {
    return new Response(null, {
      status: 200,
      headers: baseHeaders,
    });
  }

  const nodeStream = createReadStream(fullPath);
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

  return new Response(webStream, {
    status: 200,
    headers: baseHeaders,
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  return handleMediaRequest(request, path);
}

export async function HEAD(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  return handleMediaRequest(request, path);
}
