#!/usr/bin/env node
// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, console */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  KEYCHAIN_ACCOUNT,
  KEYCHAIN_SERVICE,
  SIGNING_KEY_ENV,
  rawPublicKey,
} from "./lib/release-sign.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const keysFile = path.resolve(opt("--keys") ?? path.join(here, "../packaging/release-keys.json"));
const outFile = opt("--out");
const toKeychain = args.includes("--keychain");

if ((outFile ? 1 : 0) + (toKeychain ? 1 : 0) !== 1) {
  console.error(
    "usage: release-keygen.mjs --keychain | --out <new file outside the repository>   [--keys <release-keys.json>]",
  );
  process.exit(2);
}
if (toKeychain && process.platform !== "darwin") {
  console.error(
    "--keychain needs macOS. Use --out <file> and keep the file in your password manager.",
  );
  process.exit(2);
}
if (outFile) {
  const abs = path.resolve(outFile);
  const repo = path.resolve(here, "../../..");
  if (abs.startsWith(repo + path.sep)) {
    console.error(
      "The private key must not be written inside the repository. Choose a place outside it.",
    );
    process.exit(2);
  }
  if (fs.existsSync(abs)) {
    console.error(`${abs} already exists; not overwriting it.`);
    process.exit(2);
  }
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pub = rawPublicKey(publicKey);
if (toKeychain) {
  execFileSync(
    "/usr/bin/security",
    [
      "add-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      KEYCHAIN_ACCOUNT,
      "-l",
      "Baoboo CLI release signing key",
      "-w",
      privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
} else {
  fs.writeFileSync(path.resolve(outFile), privateKey.export({ format: "pem", type: "pkcs8" }), {
    mode: 0o600,
    flag: "wx",
  });
}
const doc = JSON.parse(fs.readFileSync(keysFile, "utf8"));
doc.keys = [...new Set([...(Array.isArray(doc.keys) ? doc.keys : []), pub])];
fs.writeFileSync(keysFile, JSON.stringify(doc, null, 2) + "\n");
console.log(
  [
    `Public key ${pub} added to ${keysFile} (commit it).`,
    toKeychain
      ? `The private key is in your login Keychain ("${KEYCHAIN_SERVICE}"). Release with: pnpm --filter @baoboo/daemon pack:dist --keychain`
      : `The private key is in ${path.resolve(outFile)} (mode 0600). Move it into your password manager and delete the file; at release time: ${SIGNING_KEY_ENV}="$(cat <file>)" pnpm --filter @baoboo/daemon pack:dist`,
    "Keep a copy of the private key somewhere safe: without it no installed copy accepts a new release.",
  ].join("\n"),
);
