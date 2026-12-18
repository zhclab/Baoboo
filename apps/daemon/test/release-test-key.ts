// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { rawPublicKey, signReleaseFile } from "../src/core/release-sig.js";

export interface TestReleaseKey {
  privateKey: crypto.KeyObject;
  pub: string;
  pem: string;
  sign(name: string, bytes: Uint8Array): string;
}

export function makeTestReleaseKey(pem?: string): TestReleaseKey {
  const privateKey = pem
    ? crypto.createPrivateKey(pem)
    : crypto.generateKeyPairSync("ed25519").privateKey;
  return {
    privateKey,
    pub: rawPublicKey(privateKey),
    pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    sign: (name, bytes) => signReleaseFile(name, bytes, privateKey),
  };
}

export function writeTestReleaseKey(dir: string): {
  key: TestReleaseKey;
  args: string[];
  env: Record<string, string>;
} {
  fs.mkdirSync(dir, { recursive: true });
  const key = makeTestReleaseKey();
  fs.writeFileSync(path.join(dir, "test-release-key.pem"), key.pem, { mode: 0o600 });
  const keys = path.join(dir, "test-release-keys.json");
  fs.writeFileSync(keys, JSON.stringify({ about: "throwaway test key", keys: [key.pub] }));
  return { key, args: ["--keys", keys], env: { BAOBOO_RELEASE_SIGNING_KEY: key.pem } };
}

export function readTestReleaseKey(dir: string): TestReleaseKey {
  return makeTestReleaseKey(fs.readFileSync(path.join(dir, "test-release-key.pem"), "utf8"));
}

export function signingFetch(key: TestReleaseKey, f: typeof fetch): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (!u.endsWith(".sig")) return f(u, init);
    const inner = await f(u.slice(0, -4), init);
    if (!inner.ok) return new Response("", { status: 404 });
    const name = u.slice(0, -4).split("/").pop()!;
    return new Response(key.sign(name, Buffer.from(await inner.arrayBuffer())), { status: 200 });
  }) as unknown as typeof fetch;
}
