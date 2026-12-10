import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveCieloSopCspTarget } from "../../env";
import { getProviderCspOrigins } from "../registry";
import {
  CIELO_SOP_CONNECT_ORIGINS,
  getCieloSopConnectOrigin,
  resolveCieloCspOrigins,
} from "./csp";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const SCRIPT_REL_PATH = "public/vendor/cielo/silentorderpost-1.0.min.js";
const SCRIPT_ABS_PATH = resolve(REPO_ROOT, SCRIPT_REL_PATH);

const PINNED_SHA256 =
  "dbfadad173585405e1ab39280f89b026059da08330ddd1eeefb530847655637b";
const PINNED_BYTE_LENGTH = 8_689;

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

describe("F3c-04 AC-1: Cielo SOP self-hosted script integrity (disk + git blob)", () => {
  it("AC-1: public/vendor/cielo/silentorderpost-1.0.min.js matches pinned SHA-256 and exact byte length (with UTF-8 BOM) on disk", () => {
    const buf = readFileSync(SCRIPT_ABS_PATH);
    expect(buf.length).toBe(PINNED_BYTE_LENGTH);
    // Preserve UTF-8 BOM (ef bb bf) exactly as served by Cielo/Braspag
    expect(buf[0]).toBe(0xef);
    expect(buf[1]).toBe(0xbb);
    expect(buf[2]).toBe(0xbf);
    expect(sha256Hex(buf)).toBe(PINNED_SHA256);
  });

  it("AC-1: git index blob for public/vendor/cielo/silentorderpost-1.0.min.js is byte-identical (protected by .gitattributes)", () => {
    const lsOut = execFileSync(
      "git",
      ["ls-files", "-s", "--", SCRIPT_REL_PATH],
      { cwd: REPO_ROOT, encoding: "utf8" },
    ).trim();

    expect(lsOut.length).toBeGreaterThan(0);
    const parts = lsOut.split(/\s+/);
    const blobOid = parts[1];
    expect(blobOid).toMatch(/^[0-9a-f]{40}$/);

    const blobBuf = execFileSync("git", ["cat-file", "blob", blobOid!], {
      cwd: REPO_ROOT,
      maxBuffer: 1024 * 1024,
    });
    expect(blobBuf.length).toBe(PINNED_BYTE_LENGTH);
    expect(sha256Hex(blobBuf)).toBe(PINNED_SHA256);
  });
});

describe("F3c-04 AC-4: Cielo SOP CSP single-origin derivation and env provider validation", () => {
  it("AC-4: resolveCieloCspOrigins returns exactly one connect-src origin per (environment, provider), zero external script-src, frame-src none, no wildcards", () => {
    const matrix: Array<
      ["sandbox" | "production", "braspag" | "cielo", string]
    > = [
      ["sandbox", "braspag", "https://transactionsandbox.pagador.com.br"],
      ["production", "braspag", "https://www.pagador.com.br"],
      [
        "sandbox",
        "cielo",
        "https://transactionsandbox.cieloecommerce.cielo.com.br",
      ],
      [
        "production",
        "cielo",
        "https://transaction.cieloecommerce.cielo.com.br",
      ],
    ];

    for (const [env, provider, expectedOrigin] of matrix) {
      expect(CIELO_SOP_CONNECT_ORIGINS[provider][env]).toBe(expectedOrigin);
      expect(getCieloSopConnectOrigin(env, provider)).toBe(expectedOrigin);

      const origins = resolveCieloCspOrigins(env, provider);
      expect(origins.connectSrc).toEqual([expectedOrigin]);
      expect(origins.scriptSrc).toEqual([]);
      expect(origins.frameSrc).toEqual([]);
      expect(origins.imgSrc).toEqual([]);
      expect(expectedOrigin).not.toContain("*");
      expect(expectedOrigin).not.toBe("https://transaction.pagador.com.br");
    }
  });

  it("AC-4: CIELO_SOP_PROVIDER defaults to braspag, accepts cielo, rejects invalid values, and drives getProviderCspOrigins", () => {
    expect(resolveCieloSopCspTarget({})).toEqual({
      environment: "sandbox",
      provider: "braspag",
    });
    expect(
      resolveCieloSopCspTarget({
        CIELO_ENV: "production",
        CIELO_SOP_PROVIDER: "cielo",
      }),
    ).toEqual({
      environment: "production",
      provider: "cielo",
    });
    expect(() =>
      resolveCieloSopCspTarget({ CIELO_SOP_PROVIDER: "invalid" }),
    ).toThrow();

    expect(
      getProviderCspOrigins("cielo", undefined, {
        CIELO_ENV: "production",
        CIELO_SOP_PROVIDER: "braspag",
      }).connectSrc,
    ).toEqual(["https://www.pagador.com.br"]);

    expect(
      getProviderCspOrigins("cielo", undefined, {
        CIELO_ENV: "production",
        CIELO_SOP_PROVIDER: "cielo",
      }).connectSrc,
    ).toEqual(["https://transaction.cieloecommerce.cielo.com.br"]);
  });
});
