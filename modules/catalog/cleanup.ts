import "server-only";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { inArray, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { systemClock, type Clock } from "@/lib/time";
import {
  ORPHAN_MEDIA_MIN_AGE_MS,
  parseOrphanMediaFilename,
  selectOrphanMediaFiles,
} from "./cleanup-helpers";
import { resolveUploadsDir } from "./media";
import { importBatch, importRow, productImage } from "./schema";

const IMPORT_ROW_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const HEX_DIR_PATTERN = /^[0-9a-f]{2}$/;
const DEFAULT_BATCH_SIZE = 100;

/**
 * Deletes `import_row` entries belonging to `import_batch` records older than 30 days (F3a-06).
 */
export async function purgeOldImportRows(deps?: {
  db?: DbExecutor;
  clock?: Clock;
  batchSize?: number;
}): Promise<{ deletedCount: number }> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const batchSize = deps?.batchSize ?? 200;
  const cutoff = new Date(now.getTime() - IMPORT_ROW_RETENTION_MS);

  let deletedCount = 0;

  while (true) {
    const oldBatches = await db
      .select({ id: importBatch.id })
      .from(importBatch)
      .where(
        sql`${importBatch.createdAt} < ${cutoff} AND EXISTS (
          SELECT 1 FROM "import_row" ir WHERE ir."batch_id" = ${importBatch.id}
        )`,
      )
      .limit(batchSize);

    if (oldBatches.length === 0) break;

    const batchIds = oldBatches.map((b) => b.id);
    const deleted = await db
      .delete(importRow)
      .where(inArray(importRow.batchId, batchIds))
      .returning({ batchId: importRow.batchId });

    deletedCount += deleted.length;
    if (oldBatches.length < batchSize) break;
  }

  return { deletedCount };
}

export interface OrphanMediaCleanupResult {
  scannedCount: number;
  deletedCount: number;
  skippedCount: number;
}

function isInsideDir(baseDir: string, targetPath: string): boolean {
  const normalizedBase = baseDir.endsWith(sep) ? baseDir : `${baseDir}${sep}`;
  return targetPath.startsWith(normalizedBase);
}

/**
 * Removes orphan product media variants (`{hash[0:2]}/{hash}-{320|640|1200}.webp`)
 * from `UPLOADS_DIR` when no `product_image` row references their `storage_key`
 * and `mtime` is older than 7 days (F3a-06 AC-8).
 *
 * Security & resilience:
 * - Never follows symlinks (`lstat` + `isSymbolicLink()` check on directories and files).
 * - Verifies every resolved target path stays strictly inside canonical `UPLOADS_DIR`.
 * - Processes in batches and tolerates `ENOENT` (already removed concurrently).
 */
export async function cleanupOrphanMediaFiles(deps?: {
  db?: DbExecutor;
  clock?: Clock;
  uploadsDir?: string;
  batchSize?: number;
  minAgeMs?: number;
  logger?: Logger;
}): Promise<OrphanMediaCleanupResult> {
  const db = deps?.db ?? getDb();
  const now = (deps?.clock ?? systemClock).now();
  const batchSize = deps?.batchSize ?? DEFAULT_BATCH_SIZE;
  const minAgeMs = deps?.minAgeMs ?? ORPHAN_MEDIA_MIN_AGE_MS;
  const log = deps?.logger ?? defaultLogger;

  const rawDir = resolveUploadsDir(deps?.uploadsDir);
  let baseDir: string;
  try {
    baseDir = await realpath(rawDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { scannedCount: 0, deletedCount: 0, skippedCount: 0 };
    }
    throw error;
  }

  let scannedCount = 0;
  let deletedCount = 0;
  let skippedCount = 0;

  let topEntries;
  try {
    topEntries = await readdir(baseDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { scannedCount: 0, deletedCount: 0, skippedCount: 0 };
    }
    throw error;
  }

  const candidateBuffer: Array<{
    relativePath: string;
    fullPath: string;
    storageKey: string;
    mtimeMs: number;
  }> = [];

  async function flushBatch(): Promise<void> {
    if (candidateBuffer.length === 0) return;

    const batch = candidateBuffer.splice(0, candidateBuffer.length);
    const uniqueKeys = Array.from(new Set(batch.map((c) => c.storageKey)));

    const referencedRows = await db
      .select({ storageKey: productImage.storageKey })
      .from(productImage)
      .where(inArray(productImage.storageKey, uniqueKeys));

    const referencedSet = new Set(referencedRows.map((r) => r.storageKey));

    const toDelete = selectOrphanMediaFiles(
      batch.map((c) => ({ relativePath: c.relativePath, mtimeMs: c.mtimeMs })),
      referencedSet,
      now,
      minAgeMs,
    );

    const deletePaths = new Set(toDelete.map((d) => d.relativePath));

    for (const item of batch) {
      if (!deletePaths.has(item.relativePath)) {
        skippedCount += 1;
        continue;
      }

      if (!isInsideDir(baseDir, item.fullPath)) {
        skippedCount += 1;
        continue;
      }

      try {
        const stat = await lstat(item.fullPath);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          skippedCount += 1;
          continue;
        }
        await unlink(item.fullPath);
        deletedCount += 1;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
          // Tolerate concurrently removed files
          skippedCount += 1;
          continue;
        }
        throw error;
      }
    }
  }

  for (const dirEntry of topEntries) {
    if (dirEntry.isSymbolicLink() || !dirEntry.isDirectory()) {
      continue;
    }
    if (!HEX_DIR_PATTERN.test(dirEntry.name)) {
      continue;
    }

    const subDirPath = resolve(join(baseDir, dirEntry.name));
    if (!isInsideDir(baseDir, subDirPath)) {
      continue;
    }

    let subDirStat;
    try {
      subDirStat = await lstat(subDirPath);
    } catch {
      continue;
    }
    if (subDirStat.isSymbolicLink() || !subDirStat.isDirectory()) {
      continue;
    }

    let fileEntries;
    try {
      fileEntries = await readdir(subDirPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const fileEntry of fileEntries) {
      if (fileEntry.isSymbolicLink() || !fileEntry.isFile()) {
        continue;
      }

      const relativePath = `${dirEntry.name}/${fileEntry.name}`;
      const parsed = parseOrphanMediaFilename(relativePath);
      if (!parsed) {
        continue;
      }

      const fullPath = resolve(join(subDirPath, fileEntry.name));
      if (!isInsideDir(baseDir, fullPath)) {
        continue;
      }

      let fileStat;
      try {
        fileStat = await lstat(fullPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
          continue;
        }
        throw error;
      }

      if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
        continue;
      }

      scannedCount += 1;
      candidateBuffer.push({
        relativePath,
        fullPath,
        storageKey: parsed.storageKey,
        mtimeMs: fileStat.mtimeMs,
      });

      if (candidateBuffer.length >= batchSize) {
        await flushBatch();
      }
    }
  }

  await flushBatch();

  log.info(
    {
      jobName: "maintenance.cleanup",
      scannedCount,
      deletedCount,
      skippedCount,
    },
    "Orphan media cleanup completed",
  );

  return { scannedCount, deletedCount, skippedCount };
}
