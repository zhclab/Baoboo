// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DESKTOP_DIR, DIST } from "./paths.mjs";
import { winBinName } from "./targets.mjs";

export const HELPER_SRC = path.resolve(
  DESKTOP_DIR,
  "../daemon/native/roster-helper/prebuilt/baoboo-roster-helper",
);
export const HELPER_TRIPLES = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "universal-apple-darwin",
];

export function stageHelper(binDir = path.join(DIST, "bin")) {
  if (!fs.existsSync(HELPER_SRC)) throw new Error(`roster helper not found: ${HELPER_SRC}`);
  fs.mkdirSync(binDir, { recursive: true });
  return HELPER_TRIPLES.map((t) => {
    const dest = path.join(binDir, `baoboo-roster-helper-${t}`);
    fs.copyFileSync(HELPER_SRC, dest);
    fs.chmodSync(dest, 0o755);
    return dest;
  });
}

export const WIN_HELPER_SRC = path.resolve(
  DESKTOP_DIR,
  "../daemon/native/roster-helper-win/prebuilt/baoboo-roster-helper.exe",
);

export function stageWinHelper(binDir, arch) {
  if (!fs.existsSync(WIN_HELPER_SRC))
    throw new Error(`Windows roster helper not found: ${WIN_HELPER_SRC}`);
  fs.mkdirSync(binDir, { recursive: true });
  const dest = path.join(binDir, winBinName("baoboo-roster-helper", arch));
  fs.copyFileSync(WIN_HELPER_SRC, dest);
  return dest;
}

export const APPROVE_HELPER_DIR = path.resolve(
  DESKTOP_DIR,
  "../daemon/native/approve-helper/prebuilt",
);

export function approveHelperPin(dir = APPROVE_HELPER_DIR) {
  const sums = fs.readFileSync(path.join(dir, "SOURCE.sha256"), "utf8");
  const m = /^([0-9a-f]{64})\s+(?:\.\/)?prebuilt\/baoboo-approve-helper\s*$/m.exec(sums);
  if (!m) throw new Error(`no pin for prebuilt/baoboo-approve-helper in ${dir}/SOURCE.sha256`);
  const got = crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(dir, "baoboo-approve-helper")))
    .digest("hex");
  if (got !== m[1])
    throw new Error(
      `the approval helper is ${got} but SOURCE.sha256 pins ${m[1]}: rebuild or re-pin it`,
    );
  return m[1];
}
