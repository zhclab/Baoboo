// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export const NO_BROWSER_TOOLS = ["open", "xdg-open"] as const;

export function noBrowserDir(parent: string): string {
  const d = path.join(parent, "no-browser");
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(d).isSymbolicLink()) throw new Error("the no-browser folder is a link");
  for (const n of NO_BROWSER_TOOLS) {
    const p = path.join(d, n);
    fs.rmSync(p, { force: true });
    fs.symlinkSync("/usr/bin/false", p);
  }
  return d;
}

export const AGY_SIGN_IN_PROMPT =
  "Authentication required|Please visit the URL to log in|paste the authorization code|accounts\\.google\\.com/o/oauth2";
