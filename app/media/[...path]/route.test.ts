import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handleMediaRequest } from "./route";

const tempDirs: string[] = [];

async function makeTempUploadsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sl-media-route-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("F2-03: /media/[...path] route handler", () => {
  it("F2-03 AC-4: rejects path traversal, encoded dots, and non-matching filenames with 404", async () => {
    const uploadsDir = await makeTempUploadsDir();
    const badPaths: string[][] = [
      ["..", "..", "etc", "passwd"],
      ["%2e%2e", "passwd"],
      ["ab", "not-a-valid-hash.webp"],
      ["ab", `${"a".repeat(64)}-999.webp`],
      ["ab", `${"a".repeat(64)}-640.png`],
      ["ab", `${"a".repeat(64)}-640.webp`, "extra"],
    ];

    for (const segments of badPaths) {
      const res = await handleMediaRequest(
        new Request("http://127.0.0.1:3000/media/test"),
        segments,
        { uploadsDir },
      );
      expect(res.status).toBe(404);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("F2-03 AC-5: serves valid WebP with immutable cache, nosniff, Content-Length, ETag, and 304 on If-None-Match", async () => {
    const uploadsDir = await makeTempUploadsDir();
    const hash = "a".repeat(64);
    const shard = hash.slice(0, 2);
    const fileName = `${hash}-640.webp`;
    const sampleBytes = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "binary");

    await mkdir(join(uploadsDir, shard), { recursive: true });
    await writeFile(join(uploadsDir, shard, fileName), sampleBytes);

    const res = await handleMediaRequest(
      new Request(`http://127.0.0.1:3000/media/${shard}/${fileName}`),
      [shard, fileName],
      { uploadsDir },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-length")).toBe(String(sampleBytes.byteLength));
    const etag = res.headers.get("etag");
    expect(etag).toBe(`"${hash}-640"`);

    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(sampleBytes)).toBe(true);

    // HEAD returns headers with empty body
    const headRes = await handleMediaRequest(
      new Request(`http://127.0.0.1:3000/media/${shard}/${fileName}`, {
        method: "HEAD",
      }),
      [shard, fileName],
      { uploadsDir },
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("etag")).toBe(etag);

    // If-None-Match returns 304 Not Modified
    const notModified = await handleMediaRequest(
      new Request(`http://127.0.0.1:3000/media/${shard}/${fileName}`, {
        headers: { "if-none-match": etag! },
      }),
      [shard, fileName],
      { uploadsDir },
    );
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(etag);
  });
});
