// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PairRequestSchema,
  SignatureSchema,
  TokenRequestSchema,
  base64UrlDecode,
  base64UrlEncode,
  buildDeviceAuthPayload,
  encodePairingToken,
  fingerprintPublicKey,
  formatPairingToken,
  isValidPairingToken,
  normalizePairingToken,
} from "../src/index.js";

const EXAMPLE = {
  device_id: "0193a5c2-7b1e-7000-8000-0000000d0001",
  challenge_id: "0193a5c2-7b1e-7000-8000-0000000e0001",
  nonce: "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWo",
  expires_at: "2026-11-10T14:04:22.123Z",
};

describe("buildDeviceAuthPayload", () => {
  it("is the five spec lines joined by single newlines with no trailing newline", () => {
    const text = buildDeviceAuthPayload(EXAMPLE);
    expect(text).toBe(
      [
        "baoboo-device-auth-v1",
        "0193a5c2-7b1e-7000-8000-0000000d0001",
        "0193a5c2-7b1e-7000-8000-0000000e0001",
        "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWo",
        "2026-11-10T14:04:22.123Z",
      ].join("\n"),
    );
    expect(text.split("\n")).toHaveLength(5);
    expect(text.endsWith("\n")).toBe(false);
    expect(text.includes("\r")).toBe(false);
  });

  it("uses expires_at verbatim, not a normalised form", () => {
    const text = buildDeviceAuthPayload({ ...EXAMPLE, expires_at: "2026-11-10T14:04:22.100Z" });
    expect(text.endsWith("\n2026-11-10T14:04:22.100Z")).toBe(true);
  });

  it("signs and verifies with a real Ed25519 key, and the result fits the wire schemas", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const jwk = publicKey.export({ format: "jwk" });
    const publicKeyWire = jwk.x as string;
    expect(PairRequestSchema.shape.public_key.safeParse(publicKeyWire).success).toBe(true);

    const payload = buildDeviceAuthPayload(EXAMPLE);
    const sig = base64UrlEncode(sign(null, Buffer.from(payload, "utf8"), privateKey));
    expect(SignatureSchema.safeParse(sig).success).toBe(true);
    expect(TokenRequestSchema.safeParse({ ...EXAMPLE, signature: sig }).success).toBe(true);

    const pub = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: publicKeyWire },
      format: "jwk",
    });
    expect(verify(null, Buffer.from(payload, "utf8"), pub, Buffer.from(base64UrlDecode(sig)))).toBe(
      true,
    );
    const tampered = buildDeviceAuthPayload({
      ...EXAMPLE,
      nonce: EXAMPLE.nonce.replace("Zm9v", "Zm9w"),
    });
    expect(
      verify(null, Buffer.from(tampered, "utf8"), pub, Buffer.from(base64UrlDecode(sig))),
    ).toBe(false);
  });
});

describe("fingerprintPublicKey", () => {
  it("is SHA-256 of the raw key, first 16 bytes, 8 colon-separated hex groups", async () => {
    const zero = new Uint8Array(32);
    expect(await fingerprintPublicKey(zero)).toBe("6668:7aad:f862:bd77:6c8f:c18b:8e9f:8e20");
  });

  it("accepts the base64url wire form and agrees with node:crypto on random keys", async () => {
    for (let i = 0; i < 5; i++) {
      const raw = crypto.getRandomValues(new Uint8Array(32));
      const hex = createHash("sha256").update(raw).digest("hex").slice(0, 32);
      const expected = hex.match(/.{4}/g)!.join(":");
      expect(await fingerprintPublicKey(base64UrlEncode(raw))).toBe(expected);
      expect(await fingerprintPublicKey(raw)).toBe(expected);
    }
  });

  it("rejects keys that are not 32 bytes", async () => {
    await expect(fingerprintPublicKey(new Uint8Array(31))).rejects.toThrow(RangeError);
    await expect(fingerprintPublicKey("AAAA")).rejects.toThrow(RangeError);
  });
});

describe("base64url", () => {
  it("round-trips without padding", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 64]) {
      const bytes = crypto.getRandomValues(new Uint8Array(n));
      const s = base64UrlEncode(bytes);
      expect(s).toMatch(/^[A-Za-z0-9_-]*$/);
      expect([...base64UrlDecode(s)]).toEqual([...bytes]);
    }
  });
  it("rejects the standard alphabet", () => {
    expect(() => base64UrlDecode("a+b/")).toThrow();
  });
});

describe("pairing token", () => {
  const SPEC_TOKEN = "PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AA";

  it("accepts the spec example and its relaxed spellings", () => {
    expect(isValidPairingToken(SPEC_TOKEN)).toBe(true);
    expect(isValidPairingToken(SPEC_TOKEN.toLowerCase())).toBe(true);
    expect(isValidPairingToken(SPEC_TOKEN.replace(/-/g, " "))).toBe(true);
    expect(isValidPairingToken("PAIR7Q4X9K2MD5RTV8ZN3BHCWY6EAA")).toBe(true);
    expect(isValidPairingToken("  pair-7q4x-9k2m-d5rt-v8zn-3bhc-wy6e-aa  ")).toBe(true);
  });

  it("normalises to the 26-char body and formats back to 4-char groups", () => {
    expect(normalizePairingToken(SPEC_TOKEN)).toBe("7Q4X9K2MD5RTV8ZN3BHCWY6EAA");
    expect(formatPairingToken("7q4x9k2md5rtv8zn3bhcwy6eaa")).toBe(SPEC_TOKEN);
  });

  it("rejects wrong length, characters outside Crockford (I L O U), and junk", () => {
    expect(isValidPairingToken("")).toBe(false);
    expect(isValidPairingToken("PAIR-7Q4X-9K2M")).toBe(false);
    expect(isValidPairingToken(SPEC_TOKEN + "A")).toBe(false);
    expect(isValidPairingToken("PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AI")).toBe(false);
    expect(isValidPairingToken("PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AL")).toBe(false);
    expect(isValidPairingToken("PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AO")).toBe(false);
    expect(isValidPairingToken("PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AU")).toBe(false);
    expect(isValidPairingToken("PAIR-7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-A!")).toBe(false);
    expect(isValidPairingToken("7Q4X-9K2M-D5RT-V8ZN-3BHC-WY6E-AA-ZZ")).toBe(false);
  });

  it("encodes 16 random bytes into a valid token whose first char fits 128 bits", () => {
    for (let i = 0; i < 50; i++) {
      const token = encodePairingToken(crypto.getRandomValues(new Uint8Array(16)));
      expect(token).toMatch(/^PAIR-([0-9A-Z]{4}-){6}[0-9A-Z]{2}$/);
      expect(isValidPairingToken(token)).toBe(true);
      expect("01234567").toContain(normalizePairingToken(token)![0]);
    }
    expect(encodePairingToken(new Uint8Array(16))).toBe("PAIR-0000-0000-0000-0000-0000-0000-00");
    expect(encodePairingToken(new Uint8Array(16).fill(255))).toBe(
      "PAIR-7ZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZ",
    );
    expect(() => encodePairingToken(new Uint8Array(15))).toThrow(RangeError);
  });
});
