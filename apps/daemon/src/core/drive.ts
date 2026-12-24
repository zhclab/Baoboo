// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export const MOUNT_AREAS: Array<[string, number]> = [
  ["/Volumes", 1],
  ["/media", 2],
  ["/run/media", 2],
  ["/mnt", 1],
];

export function gone(p: string): boolean {
  try {
    fs.lstatSync(p);
    return false;
  } catch (e) {
    return ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");
  }
}

function followed(p: string, hops = 0): string {
  const { root } = path.parse(p);
  const names = p.slice(root.length).split(path.sep);
  let at = root;
  for (const [i, name] of names.entries()) {
    at = path.join(at, name);
    let to: string;
    try {
      to = fs.readlinkSync(at);
    } catch {
      continue;
    }
    if (hops > 20) break;
    return followed(path.join(path.resolve(path.dirname(at), to), ...names.slice(i + 1)), hops + 1);
  }
  return p;
}

export const realFile = (file: string): string => followed(path.resolve(file));

export function driveAway(file: string): boolean {
  const p = followed(path.resolve(file));
  if (gone(path.parse(p).root)) return true;
  return MOUNT_AREAS.some(([area, depth]) => {
    const from = followed(area);
    if (!p.startsWith(from + path.sep)) return false;
    const names = p.slice(from.length + 1).split(path.sep);
    if (names.length < depth) return false;
    const mount = path.join(from, ...names.slice(0, depth));
    try {
      return fs.readdirSync(mount).length === 0;
    } catch {
      return true;
    }
  });
}

export const movedNote = (lines: string[]): string =>
  `Baoboo did not find these, so it has stopped looking. If you moved them, Baoboo's lines went with them:\n  ${lines.join("\n  ")}`;
