// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFile } from "../core/host-spawn.js";
import fs from "node:fs";
import { launchAgentPlist } from "../core/host-paths.js";

export const APP_LOGIN_LABEL = "Baoboo";
const APP_PROGRAM = /<string>([^<]*\/Contents\/MacOS\/baoboo-desktop)<\/string>/;

export type AppLoginRemoval = "removed" | "none" | "kept" | "failed";

export interface AppLoginDeps {
  platform: NodeJS.Platform;
  userHome: string;
  uid: number;
  exists: (p: string) => boolean;
  read: (p: string) => string;
  remove: (p: string) => void;
  launchctl: (args: string[]) => Promise<void>;
}

export const realAppLoginDeps = (userHome: string): AppLoginDeps => ({
  platform: process.platform,
  userHome,
  uid: process.getuid?.() ?? -1,
  exists: (p) => fs.existsSync(p),
  read: (p) => fs.readFileSync(p, "utf8"),
  remove: (p) => fs.rmSync(p, { force: true }),
  launchctl: (args) => new Promise((ok) => execFile("/bin/launchctl", args, () => ok())),
});

export function appLoginFile(userHome: string): string {
  return launchAgentPlist(userHome, APP_LOGIN_LABEL);
}

export function xmlText(s: string): string | undefined {
  let bad = false;
  const out = s.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);|&/g,
    (m, e: string | undefined) => {
      if (e === undefined) {
        bad = true;
        return m;
      }
      if (e.startsWith("#x")) return String.fromCodePoint(parseInt(e.slice(2), 16));
      if (e.startsWith("#")) return String.fromCodePoint(parseInt(e.slice(1), 10));
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e]!;
    },
  );
  return bad ? undefined : out;
}

export async function removeStaleAppLoginItem(d: AppLoginDeps): Promise<AppLoginRemoval> {
  if (d.platform !== "darwin") return "none";
  const file = appLoginFile(d.userHome);
  if (!d.exists(file)) return "none";
  try {
    const raw = APP_PROGRAM.exec(d.read(file))?.[1];
    const program = raw === undefined ? undefined : xmlText(raw);
    if (!program || d.exists(program)) return "kept";
    if (d.uid >= 0) await d.launchctl(["bootout", `gui/${d.uid}/${APP_LOGIN_LABEL}`]);
    d.remove(file);
    return "removed";
  } catch {
    return "failed";
  }
}
