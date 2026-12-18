// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import cp from "node:child_process";
import { mapChildEnv } from "./host-guard.js";
import path from "node:path";
import { hostContext, isRunnableFile, resolveExecutable, tempDir } from "./host-paths.js";

type A = unknown[];
const withEnv =
  (shellString: boolean) =>
  (a: A): A => {
    mapChildEnv(a, shellString, (given) => given ?? (hostContext().env as NodeJS.ProcessEnv));
    return a;
  };
export const SYSTEM_TOOLS: Readonly<
  Record<string, { darwin: readonly string[]; linux: readonly string[] }>
> = {
  ps: { darwin: ["/bin/ps"], linux: ["/bin/ps", "/usr/bin/ps"] },
  launchctl: { darwin: ["/bin/launchctl"], linux: [] },
  getconf: { darwin: ["/usr/bin/getconf"], linux: ["/usr/bin/getconf", "/bin/getconf"] },
  systemctl: { darwin: [], linux: ["/usr/bin/systemctl", "/bin/systemctl"] },
  loginctl: { darwin: [], linux: ["/usr/bin/loginctl", "/bin/loginctl"] },
  security: { darwin: ["/usr/bin/security"], linux: [] },
  osascript: { darwin: ["/usr/bin/osascript"], linux: [] },
  "notify-send": { darwin: [], linux: ["/usr/bin/notify-send", "/bin/notify-send"] },
  lsof: { darwin: ["/usr/sbin/lsof"], linux: ["/usr/bin/lsof", "/usr/sbin/lsof", "/bin/lsof"] },
  sh: { darwin: ["/bin/sh"], linux: ["/bin/sh", "/usr/bin/sh"] },
  git: {
    darwin: [
      "/Library/Developer/CommandLineTools/usr/bin/git",
      "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
    ],
    linux: ["/usr/bin/git", "/bin/git"],
  },
};
export function systemToolPath(
  cmd: string,
  plat: NodeJS.Platform,
  exists: (f: string) => boolean = (f) => isRunnableFile(f, plat),
): string | undefined {
  const t = Object.hasOwn(SYSTEM_TOOLS, cmd) ? SYSTEM_TOOLS[cmd] : undefined;
  if (!t) return undefined;
  const dirs = plat === "darwin" ? t.darwin : plat === "linux" ? t.linux : [];
  return dirs.find((f) => exists(f)) ?? "";
}

export function absoluteCommand(a: A, plat: NodeJS.Platform = process.platform): A {
  if (plat === "win32") return a;
  const cmd = a[0];
  if (typeof cmd !== "string" || cmd === "" || cmd.includes("/")) return a;
  const oi = Array.isArray(a[1]) ? 2 : 1;
  const opts = a[oi] as { env?: NodeJS.ProcessEnv; shell?: unknown } | undefined;
  const sys = systemToolPath(cmd, plat);
  if (sys !== undefined && !(opts && typeof opts === "object" && opts.shell)) {
    a[0] = sys || `/nonexistent/system-tool/${cmd}`;
    return a;
  }
  if (!opts || typeof opts !== "object" || opts.shell) return a;
  const env = opts.env ?? (hostContext().env as NodeJS.ProcessEnv);
  const absPath = (env.PATH ?? "/usr/bin:/bin")
    .split(path.delimiter)
    .filter((d) => path.isAbsolute(d))
    .join(path.delimiter);
  const hit = resolveExecutable(cmd, { ...env, PATH: absPath }, plat);
  if (hit) a[0] = hit;
  else if (env.PATH !== undefined) a[oi] = { ...opts, env: { ...env, PATH: absPath } };
  return a;
}

const args = (a: A): A => absoluteCommand(withEnv(false)(a));
const forkArgs = withEnv(false);
const shell = withEnv(true);

/* eslint-disable @typescript-eslint/no-explicit-any */
export const spawn: typeof cp.spawn = ((...a: any[]) =>
  (cp.spawn as any)(...args(a))) as typeof cp.spawn;
export const spawnSync: typeof cp.spawnSync = ((...a: any[]) =>
  (cp.spawnSync as any)(...args(a))) as typeof cp.spawnSync;
export const execFile: typeof cp.execFile = ((...a: any[]) =>
  (cp.execFile as any)(...args(a))) as typeof cp.execFile;
export const execFileSync: typeof cp.execFileSync = ((...a: any[]) =>
  (cp.execFileSync as any)(...args(a))) as typeof cp.execFileSync;
export const exec: typeof cp.exec = ((...a: any[]) =>
  (cp.exec as any)(...shell(a))) as typeof cp.exec;
export const execSync: typeof cp.execSync = ((...a: any[]) =>
  (cp.execSync as any)(...shell(a))) as typeof cp.execSync;
export const fork: typeof cp.fork = ((...a: any[]) =>
  (cp.fork as any)(...forkArgs(a))) as typeof cp.fork;
/* eslint-enable @typescript-eslint/no-explicit-any */

export function spawnDarwinListHelper(stage: string, rootFd: number): cp.ChildProcess {
  if (
    process.platform !== "darwin" ||
    stage !== path.resolve(stage) ||
    path.dirname(stage) !== path.resolve(tempDir()) ||
    !/^baoboo-list-[A-Za-z0-9]+$/.test(path.basename(stage)) ||
    !Number.isSafeInteger(rootFd) ||
    rootFd < 3
  )
    throw new Error("Invalid native folder-listing launch");
  return spawn(path.join(stage, "baoboo-list-helper"), ["--protocol=1"], {
    env: {},
    stdio: ["pipe", "pipe", "ignore", rootFd],
  });
}

const CONFINED_BASE = [
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TERM|TZ|LANG)$/,
  /^LC_/,
  /^(SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/,
  /^(https?_proxy|all_proxy|no_proxy)$/i,
];
export const CREDENTIAL_NAME =
  /(API_?KEY|_KEY$|^KEY$|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE|SIGNATURE|^AWS_|^AZURE_|^GOOGLE_APPLICATION)/i;

export function confinedChildEnv(
  base: NodeJS.ProcessEnv,
  allow: readonly RegExp[] = [],
): NodeJS.ProcessEnv {
  const keep = [...CONFINED_BASE, ...allow];
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || !keep.some((r) => r.test(k)) || CREDENTIAL_NAME.test(k)) continue;
    if (/proxy$/i.test(k) && v.includes("@")) continue;
    env[k] = v;
  }
  return env;
}
