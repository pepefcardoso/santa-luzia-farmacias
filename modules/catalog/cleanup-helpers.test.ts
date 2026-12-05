import { describe, expect, it } from "vitest";
import {
  ORPHAN_MEDIA_MIN_AGE_MS,
  parseOrphanMediaFilename,
  selectOrphanMediaFiles,
} from "./cleanup-helpers";

const VALID_HASH =
  "ab1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd";
const OTHER_HASH =
  "cd9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedc";

describe("F3a-06 AC-8: orphan media filename parsing and selection (unit)", () => {
  it("AC-8: parseOrphanMediaFilename accepts valid {hash[0:2]}/{hash}-{320|640|1200}.webp paths", () => {
    for (const width of [320, 640, 1200] as const) {
      const parsed = parseOrphanMediaFilename(`ab/${VALID_HASH}-${width}.webp`);
      expect(parsed).toEqual({
        prefix: "ab",
        hash: VALID_HASH,
        width,
        storageKey: `ab/${VALID_HASH}`,
      });
    }

    // Windows backslash normalization
    const winParsed = parseOrphanMediaFilename(`ab\\${VALID_HASH}-640.webp`);
    expect(winParsed?.storageKey).toBe(`ab/${VALID_HASH}`);
  });

  it("AC-8: parseOrphanMediaFilename rejects mismatched prefix, invalid widths, extensions, and traversal", () => {
    // Prefix mismatch (dir cd != hash prefix ab)
    expect(parseOrphanMediaFilename(`cd/${VALID_HASH}-320.webp`)).toBeNull();
    // Unsupported width
    expect(parseOrphanMediaFilename(`ab/${VALID_HASH}-800.webp`)).toBeNull();
    // Wrong extension
    expect(parseOrphanMediaFilename(`ab/${VALID_HASH}-320.png`)).toBeNull();
    // Path traversal
    expect(parseOrphanMediaFilename(`../ab/${VALID_HASH}-320.webp`)).toBeNull();
    // Short hash
    expect(parseOrphanMediaFilename("ab/ab1234-320.webp")).toBeNull();
    // Uppercase hex
    expect(
      parseOrphanMediaFilename(`AB/${VALID_HASH.toUpperCase()}-320.webp`),
    ).toBeNull();
    // Arbitrary temp file
    expect(parseOrphanMediaFilename("imports/batch.csv")).toBeNull();
  });

  it("AC-8: selectOrphanMediaFiles picks only unreferenced files older than 7 days", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    const eightDaysAgo = now.getTime() - 8 * 24 * 60 * 60 * 1_000;
    const sixDaysAgo = now.getTime() - 6 * 24 * 60 * 60 * 1_000;
    const exactCutoff = now.getTime() - ORPHAN_MEDIA_MIN_AGE_MS;

    const referenced = new Set<string>([`ab/${VALID_HASH}`]);

    const selected = selectOrphanMediaFiles(
      [
        // Referenced + old -> KEEP
        { relativePath: `ab/${VALID_HASH}-320.webp`, mtimeMs: eightDaysAgo },
        // Unreferenced + old -> DELETE
        { relativePath: `cd/${OTHER_HASH}-320.webp`, mtimeMs: eightDaysAgo },
        { relativePath: `cd/${OTHER_HASH}-640.webp`, mtimeMs: eightDaysAgo },
        // Unreferenced + recent -> KEEP
        { relativePath: `cd/${OTHER_HASH}-1200.webp`, mtimeMs: sixDaysAgo },
        // Unreferenced + exact cutoff boundary -> KEEP (strictly > 7d)
        { relativePath: `cd/${OTHER_HASH}-320.webp`, mtimeMs: exactCutoff },
        // Invalid filename + old -> IGNORE
        { relativePath: "cd/notes.txt", mtimeMs: eightDaysAgo },
      ],
      referenced,
      now,
    );

    expect(selected.map((s) => s.relativePath)).toEqual([
      `cd/${OTHER_HASH}-320.webp`,
      `cd/${OTHER_HASH}-640.webp`,
    ]);
  });
});
