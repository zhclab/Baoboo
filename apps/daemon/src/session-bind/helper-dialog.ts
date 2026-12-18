// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { testOnlyEnv } from "../core/buildflags.js";
import { envGet, hasPosixModes, isWindows } from "../core/platform.js";
import { spawn } from "../core/host-spawn.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cardFor } from "./roster-content.js";
import { nativeDialogAvailable } from "./native-dialog.js";
import { ROSTER_PROMPT_PAGE, type RosterChannel } from "./roster-sync.js";

export class HelperUnavailable extends Error {}

declare const __BAOBOO_HELPER_SHA256__: string | undefined;
declare const __BAOBOO_HELPER_SHA256_WIN__: string | undefined;

export interface HelperBuild {
  sha256?: string | undefined;
  ownDir?: string | undefined;
  platform?: NodeJS.Platform | undefined;
}

export const helperFileName = (platform: NodeJS.Platform = process.platform): string =>
  isWindows(platform) ? "baoboo-roster-helper.exe" : "baoboo-roster-helper";

export function helperGuiAvailable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  session?: () => string,
): boolean {
  if (platform === "darwin") return nativeDialogAvailable(env, platform, session);
  if (isWindows(platform)) {
    if (env.BAOBOO_NO_DIALOG === "1" || env.BAOBOO_NO_NOTIFY === "1") return false;
    if (env.SSH_CONNECTION || env.SSH_TTY) return false;
    return !!envGet(env, "SESSIONNAME", platform);
  }
  return false;
}

const here = (): string => path.dirname(fileURLToPath(import.meta.url));
const buildSha = (platform: NodeJS.Platform = process.platform): string | undefined => {
  if (isWindows(platform))
    return typeof __BAOBOO_HELPER_SHA256_WIN__ !== "undefined"
      ? __BAOBOO_HELPER_SHA256_WIN__
      : undefined;
  return typeof __BAOBOO_HELPER_SHA256__ !== "undefined" ? __BAOBOO_HELPER_SHA256__ : undefined;
};

export function verifyShippedHelper(
  bin: string,
  sha256: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  try {
    const st = fs.lstatSync(bin);
    if (!st.isFile() || st.isSymbolicLink()) return false;
    if (hasPosixModes(platform) && ((st.mode & 0o111) === 0 || (st.mode & 0o022) !== 0))
      return false;
    const got = crypto.createHash("sha256").update(fs.readFileSync(bin)).digest("hex");
    return got === sha256.toLowerCase();
  } catch {
    return false;
  }
}

export function findHelper(
  env: NodeJS.ProcessEnv = process.env,
  build: HelperBuild = {},
): string | undefined {
  const dir = build.ownDir ?? here();
  const plat = build.platform ?? process.platform;
  if (!("sha256" in build)) build = { ...build, sha256: buildSha(plat) };
  const name = helperFileName(plat);
  if (build.sha256) {
    const shipped = path.resolve(dir, "../native", name);
    return verifyShippedHelper(shipped, build.sha256, plat) ? shipped : undefined;
  }
  const cands = [
    testOnlyEnv(env, "BAOBOO_ROSTER_HELPER"),
    path.resolve(dir, "../native", name),
    path.resolve(
      dir,
      isWindows(plat)
        ? "../../native/roster-helper-win/prebuilt"
        : "../../native/roster-helper/prebuilt",
      name,
    ),
  ];
  for (const c of cands) {
    if (!c) continue;
    try {
      fs.accessSync(c, isWindows(plat) ? fs.constants.R_OK : fs.constants.X_OK);
      return c;
    } catch {
    }
  }
  return undefined;
}

export function verifyDecision(stdout: string, nonce: string, ids: string[]): "allow" | "deny" {
  const lines = stdout.split("\n").filter((l) => l.trim() !== "");
  if (lines.length !== 1) return "deny";
  let j: unknown;
  try {
    j = JSON.parse(lines[0]!);
  } catch {
    return "deny";
  }
  const o = j as { nonce?: unknown; decision?: unknown; ids?: unknown };
  if (
    !o ||
    typeof o !== "object" ||
    o.nonce !== nonce ||
    o.decision !== "allow" ||
    !Array.isArray(o.ids)
  )
    return "deny";
  const got = o.ids.map(String).sort();
  const want = [...ids].sort();
  if (got.length !== want.length || got.some((x, i) => x !== want[i])) return "deny";
  return "allow";
}

export type SpawnHelper = (bin: string) => {
  stdin: { write(s: string): void; end(): void; on(ev: "error", f: (e: unknown) => void): void };
  stdout: { on(ev: "data", f: (b: Buffer) => void): void };
  on(ev: "close" | "error", f: (a?: unknown) => void): void;
  kill(): void;
};

export function helperDialogChannel(
  o: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    session?: () => string;
    helper?: string;
    verify?: (bin: string) => boolean;
    spawnHelper?: SpawnHelper;
    timeoutS?: number;
    graceS?: number;
  } = {},
): RosterChannel | undefined {
  if (!helperGuiAvailable(o.env, o.platform, o.session)) return undefined;
  const pinned = buildSha(o.platform);
  const bin = o.helper ?? findHelper(o.env, { sha256: pinned, platform: o.platform });
  if (!bin) return undefined;
  const verify =
    o.verify ??
    (pinned && !o.helper ? (b: string) => verifyShippedHelper(b, pinned, o.platform) : undefined);
  const run: SpawnHelper =
    o.spawnHelper ?? ((b) => spawn(b, [], { stdio: ["pipe", "pipe", "ignore"] }) as never);
  const timeoutS = o.timeoutS ?? 600;
  return {
    kind: "helper-dialog" as const,
    pageSize: ROSTER_PROMPT_PAGE,
    request(p) {
      if (p.friends.length === 0 || p.friends.length > ROSTER_PROMPT_PAGE)
        return Promise.resolve("deny");
      const card = cardFor(p);
      const nonce = crypto.randomBytes(16).toString("hex");
      const ids = card.items.map((i) => i.id);
      return new Promise((resolve, reject) => {
        let out = "";
        let settled = false;
        const done = (v: "allow" | "deny"): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(v);
        };
        let child: ReturnType<SpawnHelper>;
        if (verify && !verify(bin)) return reject(new HelperUnavailable("not the shipped helper"));
        try {
          child = run(bin);
        } catch (e) {
          return reject(new HelperUnavailable(String(e)));
        }
        const timer = setTimeout(
          () => {
            child.kill();
            done("deny");
          },
          (timeoutS + (o.graceS ?? 10)) * 1000,
        );
        timer.unref?.();
        child.stdout.on("data", (b) => {
          out += b.toString();
          if (out.length > 64 * 1024) {
            child.kill();
            done("deny");
          }
        });
        child.on("error", (e) => {
          if (!settled && out === "") {
            settled = true;
            clearTimeout(timer);
            reject(new HelperUnavailable(String(e)));
          }
        });
        child.on("close", () => done(verifyDecision(out, nonce, ids)));
        child.stdin.on("error", () => undefined);
        try {
          child.stdin.write(
            JSON.stringify({
              v: 1,
              nonce,
              question: card.question,
              items: card.items,
              note: card.note,
              timeout_s: timeoutS,
            }) + "\n",
          );
          child.stdin.end();
        } catch {
        }
      });
    },
  };
}

export function rosterWindowChannel(
  o: Parameters<typeof helperDialogChannel>[0] = {},
): RosterChannel | undefined {
  const helper = helperDialogChannel(o);
  if (!helper) return undefined;
  return {
    kind: "helper-dialog",
    pageSize: helper.pageSize,
    async request(p) {
      try {
        return await helper.request(p);
      } catch {
        return "deny";
      }
    },
  };
}

export const selectRosterWindow = rosterWindowChannel;
