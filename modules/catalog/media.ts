import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import sharp, { type Metadata } from "sharp";
import { getEnv } from "@/lib/env";

// Memory safety on 1 GB web container (F2-03)
sharp.concurrency(1);
sharp.cache(false);

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_FILES_PER_UPLOAD = 3;
export const MAX_IMAGES_PER_PRODUCT = 8;
export const MAX_INPUT_PIXELS = 24_000_000; // 24 MP (~100 MB uncompressed RGBA)
export const IMAGE_WIDTHS = [320, 640, 1200] as const;
export type ImageWidth = (typeof IMAGE_WIDTHS)[number];

export const MEDIA_PATH_REGEX =
  /^[0-9a-f]{2}\/[0-9a-f]{64}-(320|640|1200)\.webp$/;

export type DetectedImageFormat = "jpeg" | "png" | "webp";

export class MediaValidationError extends Error {
  readonly code:
    | "EMPTY_FILE"
    | "FILE_TOO_LARGE"
    | "UNSUPPORTED_FORMAT"
    | "ANIMATED_NOT_ALLOWED"
    | "PIXEL_LIMIT_EXCEEDED"
    | "CORRUPT_IMAGE";

  constructor(
    code: MediaValidationError["code"],
    message: string,
  ) {
    super(message);
    this.name = "MediaValidationError";
    this.code = code;
  }
}

/**
 * Validates file format strictly by magic bytes (never trusting Content-Type or extension, F2-03 AC-2).
 * Accepts only JPEG, PNG, and WebP. Rejects HTML, SVG, EXE, GIF, PDF, etc.
 */
export function detectImageFormatByMagicBytes(
  buffer: Buffer,
): DetectedImageFormat | null {
  if (buffer.byteLength < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "webp";
  }

  return null;
}

export function resolveUploadsDir(override?: string): string {
  return resolve(override ?? getEnv().UPLOADS_DIR);
}

export function buildStorageKey(hashHex: string): string {
  return `${hashHex.slice(0, 2)}/${hashHex}`;
}

export function variantRelativePath(
  storageKey: string,
  width: ImageWidth,
): string {
  return `${storageKey}-${width}.webp`;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function atomicWriteFile(
  targetPath: string,
  data: Buffer,
): Promise<void> {
  const dir = dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(tmpPath, data, { mode: 0o644 });
    await rename(tmpPath, targetPath);
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    // If another concurrent writer already placed this content-addressed file, treat as success
    if (await fileExists(targetPath)) {
      return;
    }
    throw error;
  }
}

export interface ProcessedProductImage {
  storageKey: string;
  hash: string;
  width: number;
  height: number;
  deduplicated: boolean;
}

/**
 * Validates, strips metadata, converts to sRGB WebP in 320/640/1200 px,
 * and atomically writes content-addressed variants to `UPLOADS_DIR`.
 */
export async function processAndStoreProductImage(
  buffer: Buffer,
  options?: { uploadsDir?: string },
): Promise<ProcessedProductImage> {
  if (buffer.byteLength === 0) {
    throw new MediaValidationError("EMPTY_FILE", "O arquivo de imagem está vazio.");
  }

  if (buffer.byteLength > MAX_IMAGE_BYTES) {
    throw new MediaValidationError(
      "FILE_TOO_LARGE",
      "A imagem excede o limite máximo de 5 MB.",
    );
  }

  const detected = detectImageFormatByMagicBytes(buffer);
  if (!detected) {
    throw new MediaValidationError(
      "UNSUPPORTED_FORMAT",
      "Formato de imagem não suportado. Envie apenas JPEG, PNG ou WebP.",
    );
  }

  let metadata: Metadata;
  try {
    metadata = await sharp(buffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      animated: false,
    }).metadata();
  } catch (error) {
    const msg = error instanceof Error ? error.message : "";
    if (/pixel limit/i.test(msg)) {
      throw new MediaValidationError(
        "PIXEL_LIMIT_EXCEEDED",
        "A resolução da imagem excede o limite máximo permitido (24 MP).",
      );
    }
    throw new MediaValidationError(
      "CORRUPT_IMAGE",
      "Não foi possível ler a imagem enviada. Verifique se o arquivo não está corrompido.",
    );
  }

  if (
    !metadata.width ||
    !metadata.height ||
    metadata.width <= 0 ||
    metadata.height <= 0
  ) {
    throw new MediaValidationError(
      "CORRUPT_IMAGE",
      "Dimensões de imagem inválidas.",
    );
  }

  if (metadata.format === "svg") {
    throw new MediaValidationError(
      "UNSUPPORTED_FORMAT",
      "Arquivos SVG não são permitidos.",
    );
  }

  if ((metadata.pages ?? 1) > 1) {
    throw new MediaValidationError(
      "ANIMATED_NOT_ALLOWED",
      "Imagens animadas não são permitidas.",
    );
  }

  if (metadata.width * metadata.height > MAX_INPUT_PIXELS) {
    throw new MediaValidationError(
      "PIXEL_LIMIT_EXCEEDED",
      "A resolução da imagem excede o limite máximo permitido (24 MP).",
    );
  }

  // Account for EXIF orientations 5-8 which transpose width/height after .rotate()
  const transposed =
    metadata.orientation !== undefined &&
    metadata.orientation >= 5 &&
    metadata.orientation <= 8;
  const orientedWidth = transposed ? metadata.height : metadata.width;
  const orientedHeight = transposed ? metadata.width : metadata.height;

  // Largest stored variant is capped at 1200px width without enlargement
  const scale =
    orientedWidth > 1200 ? 1200 / orientedWidth : 1;
  const finalWidth = Math.max(1, Math.round(orientedWidth * scale));
  const finalHeight = Math.max(1, Math.round(orientedHeight * scale));

  const hash = createHash("sha256").update(buffer).digest("hex");
  const storageKey = buildStorageKey(hash);
  const uploadsDir = resolveUploadsDir(options?.uploadsDir);

  // Deduplication: if all 3 variants already exist on disk, do not rewrite (F2-03 AC-11)
  const variantPaths = IMAGE_WIDTHS.map((w) => ({
    width: w,
    fullPath: join(uploadsDir, variantRelativePath(storageKey, w)),
  }));

  const existingChecks = await Promise.all(
    variantPaths.map((v) => fileExists(v.fullPath)),
  );
  if (existingChecks.every(Boolean)) {
    return {
      storageKey,
      hash,
      width: finalWidth,
      height: finalHeight,
      deduplicated: true,
    };
  }

  // Process sequentially (one variant at a time) to bound peak memory on 1 GB container
  for (const variant of variantPaths) {
    if (await fileExists(variant.fullPath)) {
      continue;
    }

    let output: Buffer;
    try {
      output = await sharp(buffer, {
        limitInputPixels: MAX_INPUT_PIXELS,
        animated: false,
      })
        .rotate()
        .toColourspace("srgb")
        .resize({ width: variant.width, withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (/pixel limit/i.test(msg)) {
        throw new MediaValidationError(
          "PIXEL_LIMIT_EXCEEDED",
          "A resolução da imagem excede o limite máximo permitido (24 MP).",
        );
      }
      throw new MediaValidationError(
        "CORRUPT_IMAGE",
        "Falha ao processar a imagem enviada.",
      );
    }

    await atomicWriteFile(variant.fullPath, output);
  }

  return {
    storageKey,
    hash,
    width: finalWidth,
    height: finalHeight,
    deduplicated: false,
  };
}
