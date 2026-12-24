// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

const folderMode = (d: string): number | undefined => {
  try {
    const st = fs.statSync(d);
    return st.isDirectory() ? st.mode : undefined;
  } catch {
    return undefined;
  }
};
const folderOwner = (d: string): number | undefined => {
  try {
    return fs.statSync(d).uid;
  } catch {
    return undefined;
  }
};

export type FolderRefusal = "not_a_folder" | "open_to_everyone" | "not_yours";

export function folderRefusal(
  d: string,
  dirMode: (d: string) => number | undefined = folderMode,
  dirOwner: (d: string) => number | undefined = folderOwner,
  myUid: number | undefined = process.getuid?.(),
): FolderRefusal | undefined {
  const mode = d && path.isAbsolute(d) ? dirMode(d) : undefined;
  if (mode === undefined) return "not_a_folder";
  if ((mode & 0o002) !== 0 && (mode & 0o1000) === 0) return "open_to_everyone";
  const owner = dirOwner(d);
  return owner !== undefined && (owner === 0 || owner === myUid) ? undefined : "not_yours";
}

export function servicePath(
  p: string | undefined,
  dirMode?: (d: string) => number | undefined,
  dirOwner?: (d: string) => number | undefined,
  myUid: number | undefined = process.getuid?.(),
): string | undefined {
  if (!p) return undefined;
  const kept: string[] = [];
  for (const d of p.split(":")) {
    if (kept.includes(d) || folderRefusal(d, dirMode, dirOwner, myUid)) continue;
    kept.push(d);
  }
  return kept.length ? kept.join(":") : undefined;
}
