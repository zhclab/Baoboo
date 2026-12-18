// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "../core/host-spawn.js";
import { cardFor, cardText, sanitizeName } from "./roster-content.js";
import type { RosterPrompt } from "./roster-sync.js";

export { sanitizeName };

export function dialogText(p: RosterPrompt): string {
  return cardText(cardFor(p));
}

let sessionCache: string | undefined;
export function macSessionName(): string {
  if (sessionCache === undefined) {
    try {
      const r = spawnSync("/bin/launchctl", ["managername"], { encoding: "utf8", timeout: 2000 });
      sessionCache = r.status === 0 ? r.stdout.trim() : "";
    } catch (e) {
      if ((e as Error).name === "RealHomeWriteError") throw e;
      sessionCache = "";
    }
  }
  return sessionCache;
}

export function nativeDialogAvailable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  session: () => string = macSessionName,
): boolean {
  if (platform !== "darwin") return false;
  if (env.BAOBOO_NO_DIALOG === "1" || env.BAOBOO_NO_NOTIFY === "1") return false;
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  return session() === "Aqua";
}

export type ScreenState = "usable" | "locked" | "display_asleep" | "unknown";

export function parseScreenState(
  root: string | undefined,
  display: string | undefined,
): ScreenState {
  if (root === undefined && display === undefined) return "unknown";
  if (root !== undefined) {
    if (/"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(root)) return "locked";
    if (/"kCGSSessionOnConsoleKey"\s*=\s*No/.test(root)) return "locked";
  }
  if (display !== undefined) {
    const cur = /"CurrentPowerState"\s*=\s*(\d+)/.exec(display);
    const max = /"MaxPowerState"\s*=\s*(\d+)/.exec(display);
    if (cur && max && Number(cur[1]) === 0 && Number(max[1]) > 0) return "display_asleep";
  }
  return "usable";
}

export function macScreenState(): ScreenState {
  const ask = (args: string[]): string | undefined => {
    try {
      const r = spawnSync("/usr/sbin/ioreg", args, { encoding: "utf8", timeout: 2000 });
      return r.status === 0 && typeof r.stdout === "string" ? r.stdout : undefined;
    } catch (e) {
      if ((e as Error).name === "RealHomeWriteError") throw e;
      return undefined;
    }
  };
  return parseScreenState(ask(["-n", "Root", "-d1"]), ask(["-n", "IODisplayWrangler"]));
}
