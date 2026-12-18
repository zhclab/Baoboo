// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import fs from "node:fs";
import { defaultBaobooHome } from "./host-paths.js";

export { expandHome } from "./host-paths.js";

export function baobooHome(env: NodeJS.ProcessEnv = process.env): string {
  const h = env.BAOBOO_HOME;
  return h && h.length > 0 ? path.resolve(h) : defaultBaobooHome();
}

export function tightenDir(dir: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32") return;
  try {
    const st = fs.statSync(dir);
    if (st.isDirectory() && (st.mode & 0o077) !== 0 && st.uid === process.getuid?.())
      fs.chmodSync(dir, 0o700);
  } catch {
  }
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  tightenDir(dir);
  return dir;
}

export interface HomePaths {
  home: string;
  config: string;
  logsDir: string;
  agentDir(deviceId: string): string;
}

export function homePaths(home: string): HomePaths {
  return {
    home,
    config: path.join(home, "config.yaml"),
    logsDir: path.join(home, "logs"),
    agentDir: (deviceId) => path.join(home, "agents", deviceId),
  };
}

export function escapesUp(rel: string): boolean {
  return rel === ".." || rel.startsWith(`..${path.sep}`) || rel.startsWith("../");
}
