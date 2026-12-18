// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import process from "node:process";
import path from "node:path";
import { bakeInstaller } from "../make-install-files.mjs";

let dir;
export function standInDir() {
  if (dir) return dir;
  dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "baoboo-standins-"));
  const log = path.join(dir, "calls.log");
  const write = (name, body) =>
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  write(
    "launchctl",
    `echo "launchctl $*" >> '${log}'\nif [ "$1" = print ]; then echo "Could not find service" >&2; exit 113; fi\nexit 0`,
  );
  write("security", `echo "security $*" >> '${log}'\nexit 44`);
  process.once("exit", () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  });
  return dir;
}
export function standInCalls() {
  try {
    return fs
      .readFileSync(path.join(standInDir(), "calls.log"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}
export function stubSystemTools(baked) {
  if (!callsRealLaunchctl(baked))
    throw new Error(
      "the installer no longer calls /bin/launchctl: update tools/install/test/host-safe.mjs",
    );
  return baked.replace(/\/bin\/launchctl\b/g, `'${path.join(standInDir(), "launchctl")}'`);
}
export function stubRemaining(text) {
  return text.replace(/\/bin\/launchctl\b/g, `'${path.join(standInDir(), "launchctl")}'`);
}
export function safeBake(text, opts) {
  return stubSystemTools(bakeInstaller(text, opts));
}
export function safeEnv() {
  return { BAOBOO_SECURITY: path.join(standInDir(), "security") };
}
export function safePath(p) {
  return `${standInDir()}${p ? `:${p}` : ""}`;
}
export function callsRealLaunchctl(text) {
  return /\/bin\/launchctl\b/.test(text);
}
