export const ORPHAN_MEDIA_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

const MEDIA_VARIANT_PATTERN =
  /^([0-9a-f]{2})\/([0-9a-f]{64})-(320|640|1200)\.webp$/;

export interface ParsedMediaFilename {
  prefix: string;
  hash: string;
  width: 320 | 640 | 1200;
  storageKey: string;
}

/**
 * Parses a relative path under `UPLOADS_DIR` (`{hash[0:2]}/{hash}-{320|640|1200}.webp`).
 * Rejects paths where the directory prefix does not match `hash.slice(0, 2)` or non-variant files.
 */
export function parseOrphanMediaFilename(
  relativePath: string,
): ParsedMediaFilename | null {
  const normalized = relativePath.replace(/\\/g, "/");
  const match = MEDIA_VARIANT_PATTERN.exec(normalized);
  if (!match) {
    return null;
  }
  const prefix = match[1]!;
  const hash = match[2]!;
  const width = Number(match[3]!) as 320 | 640 | 1200;
  if (hash.slice(0, 2) !== prefix) {
    return null;
  }
  return {
    prefix,
    hash,
    width,
    storageKey: `${prefix}/${hash}`,
  };
}

export interface MediaFileCandidate {
  relativePath: string;
  mtimeMs: number;
}

/**
 * Pure selection of orphan media files eligible for deletion (F3a-06 AC-8):
 * - Matches `{hash[0:2]}/{hash}-{320|640|1200}.webp`
 * - `storageKey` is NOT in `referencedStorageKeys`
 * - File age `now.getTime() - mtimeMs > minAgeMs` (default 7 days)
 */
export function selectOrphanMediaFiles(
  candidates: readonly MediaFileCandidate[],
  referencedStorageKeys: ReadonlySet<string>,
  now: Date,
  minAgeMs: number = ORPHAN_MEDIA_MIN_AGE_MS,
): Array<MediaFileCandidate & ParsedMediaFilename> {
  const cutoffMs = now.getTime() - minAgeMs;
  const selected: Array<MediaFileCandidate & ParsedMediaFilename> = [];

  for (const candidate of candidates) {
    const parsed = parseOrphanMediaFilename(candidate.relativePath);
    if (!parsed) continue;
    if (referencedStorageKeys.has(parsed.storageKey)) continue;
    if (candidate.mtimeMs >= cutoffMs) continue;
    selected.push({ ...candidate, ...parsed });
  }

  return selected;
}
