// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readLock } from "./lock.js";
import { replaceFile } from "./replace-file.js";

export const PROCESS_INSTANCE = randomBytes(16).toString("base64url");

export const RUN_INSTANCE_FILE = "engine.instance";
const INSTANCE_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function writeRunInstance(dir: string, instance = PROCESS_INSTANCE): () => void {
  const file = path.join(dir, RUN_INSTANCE_FILE);
  replaceFile(file, JSON.stringify({ pid: process.pid, instance }), { newMode: 0o600 });
  return () => {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: unknown };
      if (j.pid === process.pid) fs.rmSync(file, { force: true });
    } catch {
    }
  };
}

export function readRunInstance(dir: string, lockFile: string): string | undefined {
  let j: { pid?: unknown; instance?: unknown };
  try {
    j = JSON.parse(fs.readFileSync(path.join(dir, RUN_INSTANCE_FILE), "utf8")) as typeof j;
  } catch {
    return undefined;
  }
  if (typeof j.instance !== "string" || !INSTANCE_RE.test(j.instance)) return undefined;
  const holder = readLock(lockFile);
  return holder && holder.pid === j.pid ? j.instance : undefined;
}
