// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export const INSTALL_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin"];

export function servicePath(
  p: string | undefined,
  dirMode: (d: string) => number | undefined = (d) => {
    try {
      const st = fs.statSync(d);
      return st.isDirectory() ? st.mode : undefined;
    } catch {
      return undefined;
    }
  },
  dirOwner: (d: string) => number | undefined = (d) => {
    try {
      return fs.statSync(d).uid;
    } catch {
      return undefined;
    }
  },
  myUid: number | undefined = process.getuid?.(),
): string | undefined {
  if (!p) return undefined;
  const kept: string[] = [];
  for (const d of p.split(":")) {
    if (!d || !path.isAbsolute(d) || kept.includes(d)) continue;
    const mode = dirMode(d);
    if (mode === undefined || (mode & 0o002) !== 0) continue;
    if ((mode & 0o020) !== 0) {
      const owner = dirOwner(d);
      const ownedByUsOrRoot = owner !== undefined && (owner === 0 || owner === myUid);
      if (!INSTALL_FOLDERS.includes(d) || !ownedByUsOrRoot) continue;
    }
    kept.push(d);
  }
  return kept.length ? kept.join(":") : undefined;
}
