// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFile } from "../core/host-spawn.js";
import type { Store } from "../core/store.js";
import { clearHostFailure, type HostHealthEntry } from "./host-health.js";

const CHECK_MS = 5000;

export function signedInNow(
  host: string,
  bin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = CHECK_MS,
): Promise<boolean | undefined> {
  const args =
    host === "claude-code"
      ? ["auth", "status", "--json"]
      : host === "codex"
        ? ["login", "status"]
        : undefined;
  if (!args) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs, env, maxBuffer: 64 * 1024 }, (err, stdout) => {
        const e = err as { killed?: boolean; code?: unknown } | null;
        if (e && (e.killed || typeof e.code !== "number")) return resolve(undefined);
        const exit = e ? Number(e.code) : 0;
        if (host === "codex") return resolve(exit === 0 ? true : exit === 1 ? false : undefined);
        try {
          const j = JSON.parse(String(stdout)) as { loggedIn?: unknown };
          if (j.loggedIn === true && exit === 0) return resolve(true);
          if (j.loggedIn === false) return resolve(false);
        } catch {
        }
        resolve(undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

export async function unblockIfSignedIn(
  store: Store,
  blocked: HostHealthEntry,
  bin: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<HostHealthEntry | undefined> {
  if (blocked.reason !== "signed_out" || !bin) return blocked;
  if ((await signedInNow(blocked.host, bin, env)) !== true) return blocked;
  clearHostFailure(store, blocked.host);
  return undefined;
}
