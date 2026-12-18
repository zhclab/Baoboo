// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, Buffer */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

export const SIGNING_KEY_ENV = "BAOBOO_RELEASE_SIGNING_KEY";
export const KEYCHAIN_SERVICE = "baoboo-release-signing-key";
export const KEYCHAIN_ACCOUNT = "ed25519";

export function parsePrivateKey(text) {
  const t = String(text ?? "").trim();
  if (!t) return undefined;
  const key = t.includes("BEGIN")
    ? crypto.createPrivateKey(t)
    : crypto.createPrivateKey({ key: Buffer.from(t, "base64"), format: "der", type: "pkcs8" });
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error("the release signing key must be an Ed25519 key");
  return key;
}

export function loadSigningKey(env = process.env, { keychain = false } = {}) {
  if (env[SIGNING_KEY_ENV]?.trim()) return parsePrivateKey(env[SIGNING_KEY_ENV]);
  if (keychain && process.platform === "darwin") {
    let v;
    try {
      v = execFileSync(
        "/usr/bin/security",
        ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 },
      );
    } catch {
      return undefined;
    }
    return parsePrivateKey(v);
  }
  return undefined;
}

export function rawPublicKey(key) {
  const pub = key.type === "public" ? key : crypto.createPublicKey(key);
  const der = pub.export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("base64");
}

export function signingInput(name, bytes) {
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  return Buffer.from(`baoboo-release-v1\n${name}\n${sha}\n`, "utf8");
}

export function signFile(name, bytes, privateKey) {
  return `${crypto.sign(null, signingInput(name, bytes), privateKey).toString("base64")}\n`;
}
