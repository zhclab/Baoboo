// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import type net from "node:net";
import { execFile, execFileSync } from "../core/host-spawn.js";
import { processInfo } from "../core/proc.js";

export interface PeerDeps {
  platform: NodeJS.Platform;
  run(cmd: string, args: string[]): string;
  runLong(cmd: string, args: string[], ms: number): Promise<string>;
  readlink(p: string): string;
  selfPid: number;
  lookupMs?: number;
}

export const PEER_LSOF_MS = 30_000;

function runLong(cmd: string, args: string[], ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (ms <= 0) return reject(new Error("out of time"));
    let done = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("timed out"));
    }, ms);
    function finish(e: Error | undefined, out = ""): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (e) reject(e);
      else resolve(out);
    }
    const child = execFile(
      cmd,
      args,
      { encoding: "utf8", killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => finish(err ?? undefined, String(stdout)),
    );
  });
}

export const realPeerDeps = (o: { lsof?: string } = {}): PeerDeps => ({
  platform: process.platform,
  run: (cmd, args) =>
    execFileSync(cmd, args, { encoding: "utf8", timeout: 3000, maxBuffer: 16 * 1024 * 1024 }),
  runLong: (cmd, args, ms) => runLong(cmd === "lsof" && o.lsof ? o.lsof : cmd, args, ms),
  readlink: (p) => fs.readlinkSync(p),
  selfPid: process.pid,
});

export function socketFd(sock: net.Socket): number | undefined {
  const fd = (sock as unknown as { _handle?: { fd?: unknown } })._handle?.fd;
  return typeof fd === "number" && fd >= 0 ? fd : undefined;
}

interface SsRow {
  local: number;
  peer: number;
  pids: number[];
}

export function parseSsRows(text: string): SsRow[] {
  const out: SsRow[] = [];
  for (const line of text.split("\n")) {
    const m =
      /^u_(?:str|seq)\s+\S+\s+\d+\s+\d+\s+(?:.*?\s)?(\d+)\s+\S+\s+(\d+)(?:\s+users:\((.*)\))?\s*$/.exec(
        line.trim(),
      );
    if (!m) continue;
    const pids = [...(m[3] ?? "").matchAll(/pid=(\d+)/g)].map((x) => Number(x[1]));
    out.push({ local: Number(m[1]), peer: Number(m[2]), pids: [...new Set(pids)] });
  }
  return out;
}

async function linuxPeer(fd: number, d: PeerDeps, left: () => number): Promise<number | undefined> {
  let link: string;
  try {
    link = d.readlink(`/proc/self/fd/${fd}`);
  } catch {
    return undefined;
  }
  const own = /^socket:\[(\d+)\]$/.exec(link);
  if (!own) return undefined;
  let rows: SsRow[];
  try {
    rows = parseSsRows(await d.runLong("ss", ["-xpnH"], left()));
  } catch {
    return undefined;
  }
  const mine = rows.filter((r) => r.local === Number(own[1]));
  if (mine.length !== 1 || !mine[0]!.peer) return undefined;
  const theirs = rows.filter((r) => r.local === mine[0]!.peer);
  if (theirs.length !== 1) return undefined;
  const pids = theirs[0]!.pids;
  if (pids.length !== 1 || pids[0] === d.selfPid) return undefined;
  return pids[0];
}

export function darwinPeerFromLsof(mine: string, all: string, selfPid: number): number | undefined {
  const own = /^d(0x[0-9a-f]+)$/m.exec(mine)?.[1];
  if (!own) return undefined;
  const holders = new Set<number>();
  let pid: number | undefined;
  for (const l of all.split("\n")) {
    if (l.startsWith("p")) pid = Number(l.slice(1));
    else if (l === `n->${own}` && pid) holders.add(pid);
  }
  if (holders.size !== 1) return undefined;
  const p = [...holders][0]!;
  return p === selfPid ? undefined : p;
}

async function darwinPeer(
  fd: number,
  d: PeerDeps,
  left: () => number,
): Promise<number | undefined> {
  try {
    const mine = await d.runLong(
      "lsof",
      ["-nP", "-a", "-p", String(d.selfPid), "-d", String(fd), "-U", "-F", "fdn"],
      left(),
    );
    const all = await d.runLong("lsof", ["-nP", "-U", "-F", "pfdn"], left());
    return darwinPeerFromLsof(mine, all, d.selfPid);
  } catch {
    return undefined;
  }
}

export async function peerPid(
  sock: net.Socket,
  d: PeerDeps = realPeerDeps(),
): Promise<number | undefined> {
  const fd = socketFd(sock);
  if (fd === undefined) return undefined;
  const end = Date.now() + (d.lookupMs ?? PEER_LSOF_MS);
  const left = () => end - Date.now();
  if (d.platform === "linux") return linuxPeer(fd, d, left);
  if (d.platform === "darwin") return darwinPeer(fd, d, left);
  return undefined;
}

export function parentOf(
  pid: number,
  d: Pick<PeerDeps, "platform" | "run"> = realPeerDeps(),
): number | undefined {
  try {
    if (d.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const i = stat.lastIndexOf(")");
      const ppid = Number(
        stat
          .slice(i + 1)
          .trim()
          .split(/\s+/)[1],
      );
      return Number.isInteger(ppid) && ppid > 0 ? ppid : undefined;
    }
    const out = d.run("ps", ["-o", "ppid=", "-p", String(pid)]).trim();
    const ppid = Number(out);
    return Number.isInteger(ppid) && ppid > 0 ? ppid : undefined;
  } catch {
    return undefined;
  }
}

export function ancestorsOf(
  pid: number,
  parent: (p: number) => number | undefined,
  max = 64,
): number[] | undefined {
  const out: number[] = [];
  let p = pid;
  for (let i = 0; i < max; i++) {
    const up = parent(p);
    if (up === undefined) return undefined;
    if (up <= 1) return out;
    out.push(up);
    p = up;
  }
  return out;
}

export interface ProgramIdentity {
  exe(pid: number): string | undefined;
  argv(pid: number): string[] | undefined;
  argsText?(pid: number): string | undefined;
  exists?(p: string): boolean;
  env(pid: number): Record<string, string> | undefined;
  realpath(p: string): string;
  self: { exe: string; script: string | undefined };
}

const FOREIGN_CODE =
  /^(-e|-p|--eval|--print|-r|--require|--import|--loader|--experimental-loader|--inspect.*|--input-type.*)$/;

export function isOurToolProcess(pid: number, d: ProgramIdentity): boolean | "cannot_tell" {
  const exe = d.exe(pid);
  const env = d.env(pid);
  if (!exe || !env) return "cannot_tell";
  const real = (p: string): string => {
    try {
      return d.realpath(p);
    } catch {
      return p;
    }
  };
  if (real(exe) !== real(d.self.exe)) return false;
  if (env.NODE_OPTIONS && env.NODE_OPTIONS.trim() !== "") return false;
  const argv = d.argv(pid);
  if (!argv) {
    const text = d.argsText?.(pid);
    return text === undefined ? "cannot_tell" : joinedArgsAreOurs(text, d);
  }
  if (!d.self.script) return argv[1] === "mcp";
  const rest = argv.slice(1);
  const at = rest.findIndex((a) => !a.startsWith("-"));
  if (at < 0) return false;
  if (rest.slice(0, at).some((a) => FOREIGN_CODE.test(a) || a.startsWith("-"))) return false;
  if (real(rest[at]!) !== real(d.self.script)) return false;
  return rest[at + 1] === "mcp";
}

export function joinedArgsAreOurs(
  text: string,
  d: Pick<ProgramIdentity, "realpath" | "exists" | "self">,
): boolean | "cannot_tell" {
  const real = (p: string): string => {
    try {
      return d.realpath(p);
    } catch {
      return p;
    }
  };
  const exe = d.self.exe;
  const argv0 = [...new Set([exe, real(exe), path.basename(exe), "node"])].filter(
    (x) => !/\s/.test(x),
  );
  const scripts = d.self.script ? [...new Set([d.self.script, real(d.self.script)])] : [];
  const line = text.trim();
  for (const a0 of argv0) {
    if (scripts.length === 0) {
      if (line === `${a0} mcp` || line.startsWith(`${a0} mcp `)) return true;
      continue;
    }
    for (const sc of scripts) {
      const head = `${a0} ${sc} mcp`;
      if (line !== head && !line.startsWith(`${head} `)) continue;
      for (let i = sc.indexOf(" "); i > 0; i = sc.indexOf(" ", i + 1)) {
        const exists = d.exists ?? ((p: string) => fs.existsSync(p));
        if (exists(sc.slice(0, i))) return "cannot_tell";
      }
      return true;
    }
  }
  return false;
}

export function realProgramIdentity(platform: NodeJS.Platform = process.platform): ProgramIdentity {
  const linux = platform === "linux";
  const ps = (args: string[]): string =>
    execFileSync("ps", args, { encoding: "utf8", timeout: 3000 });
  return {
    exe: (pid) => processInfo(pid).exe,
    argv: (pid) => {
      try {
        if (linux)
          return fs
            .readFileSync(`/proc/${pid}/cmdline`, "utf8")
            .split("\0")
            .filter((x) => x !== "");
        return undefined;
      } catch {
        return undefined;
      }
    },
    argsText: (pid) => {
      try {
        const out = ps(["-ww", "-o", "args=", "-p", String(pid)]).replace(/\n+$/, "");
        return out.trim() ? out : undefined;
      } catch {
        return undefined;
      }
    },
    exists: (p) => fs.existsSync(p),
    env: (pid) => {
      try {
        if (linux) {
          const out: Record<string, string> = {};
          for (const kv of fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) {
            const i = kv.indexOf("=");
            if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1);
          }
          return out;
        }
        const out = ps(["eww", "-o", "command=", "-p", String(pid)]);
        const m = /(?:^|\s)NODE_OPTIONS=(\S*)/.exec(out);
        return m ? { NODE_OPTIONS: m[1]! } : {};
      } catch {
        return undefined;
      }
    },
    realpath: (p) => fs.realpathSync(p),
    self: { exe: process.execPath, script: process.argv[1] },
  };
}

export function startOf(pid: number): number | undefined {
  const p = processInfo(pid);
  return p.alive ? p.startEpochMs : undefined;
}
