// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import {
  grantSigningBytes,
  revocationSigningBytes,
  teamRevocationSigningBytes,
  teamSigningBytes,
  type ApproverKey,
  type RevocationBody,
  type TeamRevocationBody,
} from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";

export const sha256Hex = (s: string | Uint8Array): string =>
  crypto
    .createHash("sha256")
    .update(typeof s === "string" ? Buffer.from(s, "utf8") : s)
    .digest("hex");

export function approverKeyId(publicKeyB64: string): string {
  return crypto
    .createHash("sha256")
    .update(Buffer.from(publicKeyB64, "base64url"))
    .digest("hex")
    .slice(0, 32);
}

export function verifyEd25519(publicKeyB64: string, bytes: Uint8Array, sigB64: string): boolean {
  try {
    const raw = Buffer.from(publicKeyB64, "base64url");
    const sig = Buffer.from(sigB64, "base64url");
    if (raw.length !== 32 || sig.length !== 64) return false;
    const key = crypto.createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: publicKeyB64 },
      format: "jwk",
    });
    return crypto.verify(null, Buffer.from(bytes), key, sig);
  } catch {
    return false;
  }
}

export function verifyGrantSignature(key: ApproverKey, canonical: string, sigB64: string): boolean {
  if (key.alg !== "ed25519") return false;
  if (approverKeyId(key.public_key) !== key.key_id) return false;
  return verifyEd25519(key.public_key, grantSigningBytes(canonical), sigB64);
}

export function signRevocations(key: DeviceKey, body: RevocationBody): string {
  const text = Buffer.from(revocationSigningBytes(body)).toString("utf8");
  return key.sign(text);
}

export function verifyRevocations(
  devicePublicKeyB64: string,
  body: RevocationBody,
  sig: string,
): boolean {
  try {
    return verifyEd25519(devicePublicKeyB64, revocationSigningBytes(body), sig);
  } catch {
    return false;
  }
}


export function verifyTeamSignature(key: ApproverKey, canonical: string, sigB64: string): boolean {
  if (key.alg !== "ed25519") return false;
  if (approverKeyId(key.public_key) !== key.key_id) return false;
  return verifyEd25519(key.public_key, teamSigningBytes(canonical), sigB64);
}

export function signTeamRevocations(key: DeviceKey, body: TeamRevocationBody): string {
  return key.sign(Buffer.from(teamRevocationSigningBytes(body)).toString("utf8"));
}

export function verifyTeamRevocations(
  devicePublicKeyB64: string,
  body: TeamRevocationBody,
  sig: string,
): boolean {
  try {
    return verifyEd25519(devicePublicKeyB64, teamRevocationSigningBytes(body), sig);
  } catch {
    return false;
  }
}
