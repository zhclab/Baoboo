// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export const SWAP_NOTE = ".baoboo-swap";

function inodeOf(p: string): string | undefined {
  try {
    return String(fs.lstatSync(p).ino);
  } catch {
    return undefined;
  }
}

export function settleSwap(live: string): boolean {
  const root = path.dirname(live);
  const noteFile = path.join(root, SWAP_NOTE);
  let text: string;
  try {
    text = fs.readFileSync(noteFile, "utf8");
  } catch {
    return true;
  }
  const kv = new Map<string, string>();
  for (const l of text.split("\n")) {
    const i = l.indexOf("=");
    if (i > 0) kv.set(l.slice(0, i), l.slice(i + 1));
  }
  const old = kv.get("old") ?? "";
  const next = kv.get("new") ?? "";
  const real = (p: string): string | undefined => {
    try {
      return fs.realpathSync(p);
    } catch {
      return undefined;
    }
  };
  const realRoot = real(root);
  const ours = (p: string, tag: string): boolean =>
    path.isAbsolute(p) &&
    path.normalize(p) === p &&
    path.basename(p).startsWith(`.baoboo-cli-${tag}.`) &&
    realRoot !== undefined &&
    real(path.dirname(p)) === realRoot;
  if (!ours(old, "old") || !ours(next, "new")) return true;
  const has = (d: string): boolean => fs.existsSync(path.join(d, "bin", "baoboo.mjs"));
  if (fs.existsSync(live)) return has(live);
  {
    const oldId = kv.get("old_id");
    try {
      if (oldId && inodeOf(old) === oldId && has(old)) {
        fs.renameSync(old, live);
        fs.rmSync(noteFile, { force: true });
      } else if (has(next))
        fs.renameSync(next, live);
      else return false;
    } catch {
      return false;
    }
  }
  return has(live);
}
