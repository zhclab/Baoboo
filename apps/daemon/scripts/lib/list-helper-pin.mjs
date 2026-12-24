// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const LIST_HELPER_NAME = "baoboo-list-helper";
export const LIST_HELPER_IDENTIFIER = "com.heybaoboo.list-helper";
export const LIST_HELPER_RESOURCE = `native/${LIST_HELPER_NAME}`;
export const LIST_HELPER_DIR = "apps/daemon/native/list-helper";
export const LIST_HELPER_PREBUILT = `prebuilt/${LIST_HELPER_NAME}`;
const PINNED = ["main.swift", "build.sh", LIST_HELPER_PREBUILT];
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function readFile(file, executable = false) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || (executable && !(stat.mode & 0o111)))
    throw new Error(
      `Expected a regular${executable ? " executable" : ""} list helper input: ${file}`,
    );
  return fs.readFileSync(file);
}

export function readListHelperPin(dir) {
  const manifest = path.join(dir, "prebuilt", "SOURCE.sha256");
  const text = readFile(manifest).toString("utf8");
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  const pins = new Map();
  for (const entry of lines) {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(entry);
    if (!m || !PINNED.includes(m[2]) || pins.has(m[2]))
      throw new Error(`Invalid list helper pin manifest: ${manifest}`);
    pins.set(m[2], m[1]);
  }
  if (pins.size !== PINNED.length)
    throw new Error(`Incomplete list helper pin manifest: ${manifest}`);
  let result;
  for (const rel of PINNED) {
    const file = path.join(dir, rel);
    const bytes = readFile(file, rel === LIST_HELPER_PREBUILT);
    const actual = sha256(bytes);
    if (actual !== pins.get(rel)) throw new Error(`List helper hash mismatch: ${file}`);
    if (rel === LIST_HELPER_PREBUILT) result = { file, sha256: actual, bytes };
  }
  return result;
}

export function listHelperBundleFindings({ label, file, bundle, pin }) {
  let shipped;
  try {
    shipped = sha256(readFile(file, true));
  } catch {
    return [`${label}: no regular executable list helper`];
  }
  const findings = [];
  if (shipped !== pin) findings.push(`${label}: list helper differs from the verified source pin`);
  if (!bundle.includes(JSON.stringify(shipped)))
    findings.push(`${label}: the bundled program does not pin the list helper it ships`);
  return findings;
}
