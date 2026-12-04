import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import nextConfig from "@/next.config";
import {
  detectImageFormatByMagicBytes,
  IMAGE_WIDTHS,
  MAX_IMAGE_BYTES,
  MediaValidationError,
  processAndStoreProductImage,
  variantRelativePath,
} from "./media";

const tempDirs: string[] = [];

async function makeTempUploadsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "sl-media-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("F2-03: product media processing, storage, and /media route", () => {
  it("F2-03 AC-1: strips EXIF/GPS metadata from PNG and outputs sRGB WebP variants (320/640/1200)", async () => {
    const uploadsDir = await makeTempUploadsDir();
    const pngWithExif = await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 4,
        background: { r: 30, g: 120, b: 90, alpha: 1 },
      },
    })
      .withExif({
        IFD0: {
          Make: "TestCamera",
          ImageDescription: "GPS-Test-Image",
        },
      })
      .png()
      .toBuffer();

    const result = await processAndStoreProductImage(pngWithExif, {
      uploadsDir,
    });

    expect(result.storageKey).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{64}$/);
    expect(result.width).toBe(800);
    expect(result.height).toBe(600);
    expect(result.deduplicated).toBe(false);

    for (const width of IMAGE_WIDTHS) {
      const fullPath = join(
        uploadsDir,
        variantRelativePath(result.storageKey, width),
      );
      const savedBytes = await readFile(fullPath);
      const meta = await sharp(savedBytes).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.space).toBe("srgb");
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.iptc).toBeUndefined();
    }
  });

  it("F2-03 AC-2: rejects HTML, SVG, and EXE payloads disguised as .jpg by magic bytes", async () => {
    const uploadsDir = await makeTempUploadsDir();
    const payloads = [
      Buffer.from("<html><body><script>alert(1)</script></body></html>"),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'),
      Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0xff]),
    ];

    for (const payload of payloads) {
      expect(detectImageFormatByMagicBytes(payload)).toBeNull();
      await expect(
        processAndStoreProductImage(payload, { uploadsDir }),
      ).rejects.toThrow(MediaValidationError);
    }
  });

  it("F2-03 AC-3: rejects files > 5 MB and synthetic images exceeding 24 MP pixel limit", async () => {
    const uploadsDir = await makeTempUploadsDir();

    // > 5 MB buffer rejected immediately before decoding
    const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1, 0xff);
    await expect(
      processAndStoreProductImage(oversized, { uploadsDir }),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });

    // > 24 MP synthetic PNG (5000 x 5000 = 25 MP, compresses to a few KB)
    const hugePixelsPng = await sharp({
      create: {
        width: 5000,
        height: 5000,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();

    expect(hugePixelsPng.byteLength).toBeLessThan(MAX_IMAGE_BYTES);
    await expect(
      processAndStoreProductImage(hugePixelsPng, { uploadsDir }),
    ).rejects.toMatchObject({ code: "PIXEL_LIMIT_EXCEEDED" });
  });

  it("F2-03 AC-11: re-uploading identical bytes deduplicates without rewriting files", async () => {
    const uploadsDir = await makeTempUploadsDir();
    const imgBuf = await sharp({
      create: {
        width: 300,
        height: 300,
        channels: 3,
        background: { r: 10, g: 50, b: 90 },
      },
    })
      .png()
      .toBuffer();

    const first = await processAndStoreProductImage(imgBuf, { uploadsDir });
    expect(first.deduplicated).toBe(false);

    const sampleFile = join(
      uploadsDir,
      variantRelativePath(first.storageKey, 320),
    );
    const statBefore = await stat(sampleFile);

    const second = await processAndStoreProductImage(imgBuf, { uploadsDir });
    expect(second.deduplicated).toBe(true);
    expect(second.storageKey).toBe(first.storageKey);

    const statAfter = await stat(sampleFile);
    expect(statAfter.ino).toBe(statBefore.ino);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);
  });

  it("F2-03 AC-12 & AC-13: next.config.ts sets serverActions.bodySizeLimit to 6mb (and serverExternalPackages includes sharp) and processor accepts a ~5 MB valid image", async () => {
    const limit = nextConfig.experimental?.serverActions?.bodySizeLimit;
    expect(limit).toBe("6mb");
    expect(nextConfig.serverExternalPackages).toContain("sharp");

    const uploadsDir = await makeTempUploadsDir();
    // Build a valid PNG padded with trailing bytes? No, use uncompressed noisy PNG near 4.8 MB (<= 5 MB, < 24 MP)
    const width = 1280;
    const height = 1280; // 1.63 MP
    const raw = Buffer.alloc(width * height * 3);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = (i * 31 + (i >> 8) * 17) & 0xff;
    }
    const largeValidPng = await sharp(raw, {
      raw: { width, height, channels: 3 },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();

    expect(largeValidPng.byteLength).toBeGreaterThan(4 * 1024 * 1024);
    expect(largeValidPng.byteLength).toBeLessThanOrEqual(MAX_IMAGE_BYTES);

    const res = await processAndStoreProductImage(largeValidPng, { uploadsDir });
    expect(res.width).toBe(1200);
    expect(res.height).toBe(1200);
  });
});
