import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { parseRequiredEnv } from "./env";

const ALGORITHM = "aes-256-gcm";
const FORMAT_VERSION = "v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeBase64Exact(raw: string): Buffer | null {
  if (raw.length === 0 || raw.length % 4 !== 0 || !BASE64_PATTERN.test(raw)) {
    return null;
  }
  const decoded = Buffer.from(raw, "base64");
  if (decoded.toString("base64") !== raw) {
    return null;
  }
  return decoded;
}

const fieldEncryptionKeyEnvSchema = z.object({
  FIELD_ENCRYPTION_KEY: z
    .string()
    .min(1, "FIELD_ENCRYPTION_KEY is required")
    .refine(
      (val) => {
        const decoded = decodeBase64Exact(val.trim());
        return decoded !== null && decoded.length === KEY_BYTES;
      },
      "FIELD_ENCRYPTION_KEY must be a valid base64-encoded 32-byte key",
    ),
});

/**
 * Generic error thrown on encryption/decryption failure.
 * Intentionally never includes plaintext, ciphertext, key material, or crypto internals.
 */
export class CryptoError extends Error {
  constructor(message = "Field cryptographic operation failed.") {
    super(message);
    this.name = "CryptoError";
  }
}

/**
 * Lazily reads and validates `FIELD_ENCRYPTION_KEY` (32 bytes, base64).
 * Never called at boot/import time (matches `getOrderAccessCookieSecret` pattern).
 */
export function getFieldEncryptionKey(
  source?: Record<string, string | undefined>,
): Buffer {
  const parsed = parseRequiredEnv(fieldEncryptionKeyEnvSchema, source);
  const decoded = decodeBase64Exact(parsed.FIELD_ENCRYPTION_KEY.trim());
  if (!decoded || decoded.length !== KEY_BYTES) {
    throw new CryptoError("Invalid field encryption key.");
  }
  return decoded;
}

function resolveKey(key?: Buffer): Buffer {
  const resolved = key ?? getFieldEncryptionKey();
  if (!Buffer.isBuffer(resolved) || resolved.length !== KEY_BYTES) {
    throw new CryptoError("Invalid field encryption key.");
  }
  return resolved;
}

/**
 * Encrypts a UTF-8 string using AES-256-GCM with a random 12-byte IV.
 * Output format: `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>` (versioned for future key rotation).
 */
export function encrypt(plaintext: string, key?: Buffer): string {
  const keyBuf = resolveKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keyBuf, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${FORMAT_VERSION}:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

/**
 * Decrypts a `v1:<iv>:<tag>:<ciphertext>` payload encrypted with AES-256-GCM.
 * Throws a generic `CryptoError` on any format error, tampering, or key mismatch.
 */
export function decrypt(payload: string, key?: Buffer): string {
  const keyBuf = resolveKey(key);

  if (typeof payload !== "string") {
    throw new CryptoError();
  }

  const parts = payload.split(":");
  if (parts.length !== 4) {
    throw new CryptoError();
  }

  const [version, ivB64, tagB64, ciphertextB64] = parts;
  if (version !== FORMAT_VERSION || !ivB64 || !tagB64 || ciphertextB64 === undefined) {
    throw new CryptoError();
  }

  const iv = decodeBase64Exact(ivB64);
  const tag = decodeBase64Exact(tagB64);
  const ciphertext =
    ciphertextB64 === "" ? Buffer.alloc(0) : decodeBase64Exact(ciphertextB64);

  if (
    !iv ||
    iv.length !== IV_BYTES ||
    !tag ||
    tag.length !== AUTH_TAG_BYTES ||
    !ciphertext
  ) {
    throw new CryptoError();
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, keyBuf, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new CryptoError();
  }
}
