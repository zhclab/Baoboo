// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { formatBaobooId } from "@baoboo/protocol";
import { CONNECT_ANOTHER, LINUX_SETUP_KEY } from "./reconnect.js";
import { hasPosixModes, permissionFix } from "./platform.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { registerPemSecret } from "./own-secrets.js";

export const b64url = (b: Buffer | Uint8Array): string => Buffer.from(b).toString("base64url");

export interface DeviceKey {
  publicKeyB64: string;
  fingerprint: string;
  sign(message: string): string;
}

export function publicKeyRaw(publicKey: crypto.KeyObject): Buffer {
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("unexpected public key format");
  return Buffer.from(jwk.x, "base64url");
}

export function fingerprintOf(raw: Buffer): string {
  const hex = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 32);
  return hex.match(/.{4}/g)!.join(":");
}

export function deviceKeyFromPrivate(privateKey: crypto.KeyObject): DeviceKey {
  const raw = publicKeyRaw(crypto.createPublicKey(privateKey));
  return {
    publicKeyB64: b64url(raw),
    fingerprint: fingerprintOf(raw),
    sign: (message) => b64url(crypto.sign(null, Buffer.from(message, "utf8"), privateKey)),
  };
}

export interface GeneratedKey {
  privateKey: crypto.KeyObject;
  key: DeviceKey;
}

export function generateDeviceKey(): GeneratedKey {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  return { privateKey, key: deviceKeyFromPrivate(privateKey) };
}

export function saveDeviceKey(file: string, privateKey: crypto.KeyObject): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeSync(fd, pem);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(file, 0o600);
}

export class DeviceKeyError extends Error {
  constructor(
    message: string,
    readonly reason: "missing" | "insecure" | "unreadable" | "damaged",
    readonly fix?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DeviceKeyError";
  }
  handle?: string;
}

export function lostKeyStep(handle: string): string {
  return `To take it off this computer, run:\n  baoboo ai remove ${handle}\nThen open ${formatBaobooId(handle)} in My AIs in the Baoboo app, remove the old computer under Settings, ${CONNECT_ANOTHER.replace("choose Settings, then ", "choose ")}. ${LINUX_SETUP_KEY}`;
}

export function loadDeviceKey(file: string): DeviceKey {
  const failed = (e: unknown): DeviceKeyError => {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT"
      ? new DeviceKeyError(
          `This computer's key for this AI is missing (${file}).`,
          "missing",
          undefined,
          { cause: e },
        )
      : new DeviceKeyError(
          `This computer's key for this AI could not be read (${file}).`,
          "unreadable",
          permissionFix(file, "key"),
          { cause: e },
        );
  };
  let mode: number;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch (e) {
    throw failed(e);
  }
  if (hasPosixModes() && (mode & 0o077) !== 0) {
    const fix = permissionFix(file, "key");
    throw new DeviceKeyError(
      `Other users on this computer can read this AI's key (${file}), so Baoboo won't use it until only you can. To see how to fix that, run:\n  baoboo doctor`,
      "insecure",
      fix,
    );
  }
  let pem: Buffer;
  try {
    pem = fs.readFileSync(file);
  } catch (e) {
    throw failed(e);
  }
  registerPemSecret(pem.toString("utf8"));
  try {
    return deviceKeyFromPrivate(crypto.createPrivateKey(pem));
  } catch (e) {
    throw new DeviceKeyError(
      `This computer's key for this AI is damaged (${file}).`,
      "damaged",
      undefined,
      {
        cause: e,
      },
    );
  }
}
