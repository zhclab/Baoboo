// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hostGuardActive } from "../core/host-guard.js";
import { tempDir } from "../core/host-paths.js";

export interface RunTemp {
  dir: string;
  env: Record<string, string>;
  remove(): void;
}

const tempRoot = (): string =>
  hostGuardActive()
    ? path.dirname(fs.realpathSync(tempDir()))
    : process.platform === "darwin"
      ? "/private/tmp"
      : "/tmp";

const uid = (): string => String(process.getuid?.() ?? "");

export function aiTempFolder(handle: string): string {
  const h = crypto.createHash("sha256").update(`baoboo-temp:${uid()}:${handle}`).digest("hex");
  return path.join(tempRoot(), `bb-${h.slice(0, 8)}`);
}

export function ensureAiTempFolder(handle: string): string {
  const dir = aiTempFolder(handle);
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid()))
    throw new Error(`the AI's temp folder is not Baoboo's own: ${dir}`);
  if ((st.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
  return dir;
}

export function makeRunTemp(handle: string): RunTemp {
  const parent = ensureAiTempFolder(handle);
  for (let attempt = 0; attempt < 16; attempt++) {
    const dir = path.join(parent, crypto.randomBytes(2).toString("hex"));
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    }
    return {
      dir,
      env: { TMPDIR: `${dir}/`, TMP: dir, TEMP: dir, CLAUDE_CODE_TMPDIR: dir },
      remove: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
  }
  throw new Error("no free name for the run's temp folder");
}

export function makeTaskTemp(): RunTemp {
  const root = tempRoot();
  for (let attempt = 0; attempt < 16; attempt++) {
    const parent = path.join(root, `bb-${crypto.randomBytes(4).toString("hex")}`);
    try {
      fs.mkdirSync(parent, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    }
    const dir = path.join(parent, crypto.randomBytes(2).toString("hex"));
    fs.mkdirSync(dir, { mode: 0o700 });
    return {
      dir,
      env: { TMPDIR: `${dir}/`, TMP: dir, TEMP: dir, CLAUDE_CODE_TMPDIR: dir },
      remove: () => fs.rmSync(parent, { recursive: true, force: true }),
    };
  }
  throw new Error("no free name for the task's temp folder");
}
