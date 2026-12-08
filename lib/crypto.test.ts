import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CryptoError,
  decrypt,
  encrypt,
  getFieldEncryptionKey,
} from "./crypto";
import { EnvValidationError } from "./env";

function makeKey(): Buffer {
  return randomBytes(32);
}

describe("F3a-05 AC-1: lib/crypto AES-256-GCM field encryption", () => {
  it("AC-1: round-trips plaintext and uses v1:<iv>:<tag>:<ciphertext> format", () => {
    const key = makeKey();
    const plaintext = "12345678909";

    const encrypted = encrypt(plaintext, key);
    const parts = encrypted.split(":");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("v1");
    expect(Buffer.from(parts[1]!, "base64").length).toBe(12);
    expect(Buffer.from(parts[2]!, "base64").length).toBe(16);
    expect(encrypted).not.toContain(plaintext);

    expect(decrypt(encrypted, key)).toBe(plaintext);
  });

  it("AC-1: handles empty string and UTF-8 characters", () => {
    const key = makeKey();
    expect(decrypt(encrypt("", key), key)).toBe("");
    expect(decrypt(encrypt("São Paulo — Tubarão/SC", key), key)).toBe(
      "São Paulo — Tubarão/SC",
    );
  });

  it("AC-1: two encrypts of the same value produce different ciphertexts (random IV)", () => {
    const key = makeKey();
    const a = encrypt("52998224725", key);
    const b = encrypt("52998224725", key);

    expect(a).not.toBe(b);
    expect(a.split(":")[1]).not.toBe(b.split(":")[1]);
    expect(decrypt(a, key)).toBe("52998224725");
    expect(decrypt(b, key)).toBe("52998224725");
  });

  it("AC-1: rejects tampered ciphertext, auth tag, or IV with generic CryptoError", () => {
    const key = makeKey();
    const encrypted = encrypt("52998224725", key);
    const [ver, ivB64, tagB64, ctB64] = encrypted.split(":");

    // Tamper ciphertext byte
    const ctBuf = Buffer.from(ctB64!, "base64");
    ctBuf[0] = (ctBuf[0]! ^ 0xff) & 0xff;
    const tamperedCt = `${ver}:${ivB64}:${tagB64}:${ctBuf.toString("base64")}`;
    expect(() => decrypt(tamperedCt, key)).toThrow(CryptoError);

    // Tamper auth tag byte
    const tagBuf = Buffer.from(tagB64!, "base64");
    tagBuf[0] = (tagBuf[0]! ^ 0xff) & 0xff;
    const tamperedTag = `${ver}:${ivB64}:${tagBuf.toString("base64")}:${ctB64}`;
    expect(() => decrypt(tamperedTag, key)).toThrow(CryptoError);

    // Tamper IV byte
    const ivBuf = Buffer.from(ivB64!, "base64");
    ivBuf[0] = (ivBuf[0]! ^ 0xff) & 0xff;
    const tamperedIv = `${ver}:${ivBuf.toString("base64")}:${tagB64}:${ctB64}`;
    expect(() => decrypt(tamperedIv, key)).toThrow(CryptoError);
  });

  it("AC-1: rejects decryption with a different key without leaking plaintext", () => {
    const keyA = makeKey();
    const keyB = makeKey();
    const secret = "52998224725";
    const encrypted = encrypt(secret, keyA);

    let thrown: unknown;
    try {
      decrypt(encrypted, keyB);
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(CryptoError);
    expect((thrown as Error).message).not.toContain(secret);
    expect((thrown as Error).message).not.toContain(keyA.toString("base64"));
  });

  it("AC-1: rejects malformed payloads and unknown versions", () => {
    const key = makeKey();
    const valid = encrypt("test", key);
    const [, iv, tag, ct] = valid.split(":");

    expect(() => decrypt("", key)).toThrow(CryptoError);
    expect(() => decrypt("not-valid", key)).toThrow(CryptoError);
    expect(() => decrypt(`v2:${iv}:${tag}:${ct}`, key)).toThrow(CryptoError);
    expect(() => decrypt(`v1:${iv}:${tag}`, key)).toThrow(CryptoError);
    expect(() => decrypt(`v1:AAAA:${tag}:${ct}`, key)).toThrow(CryptoError);
    expect(() => decrypt(`v1:${iv}:AAAA:${ct}`, key)).toThrow(CryptoError);
    expect(() => decrypt(`v1:${iv}:${tag}:!!!notbase64!!!`, key)).toThrow(
      CryptoError,
    );
  });

  it("AC-1: lazily validates FIELD_ENCRYPTION_KEY (32 bytes base64)", () => {
    const validKey = makeKey().toString("base64");
    const loaded = getFieldEncryptionKey({ FIELD_ENCRYPTION_KEY: validKey });
    expect(loaded.length).toBe(32);

    expect(() => getFieldEncryptionKey({})).toThrow(EnvValidationError);
    expect(() =>
      getFieldEncryptionKey({
        FIELD_ENCRYPTION_KEY: randomBytes(16).toString("base64"),
      }),
    ).toThrow(EnvValidationError);
    expect(() =>
      getFieldEncryptionKey({ FIELD_ENCRYPTION_KEY: "not-valid-base64!!!" }),
    ).toThrow(EnvValidationError);
  });
});
