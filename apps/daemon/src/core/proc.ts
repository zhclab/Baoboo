// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "./host-spawn.js";
import fs from "node:fs";
import path from "node:path";

export interface ProcInfo {
  alive: boolean;
  start?: string;
  startEpochMs?: number;
  exe?: string;
}

const USER_HZ = 100;

export function procStartTicks(stat: string): number | undefined {
  const i = stat.lastIndexOf(")");
  if (i < 0) return undefined;
  const f = stat
    .slice(i + 1)
    .trim()
    .split(/\s+/);
  const n = Number(f[19]);
  return Number.isFinite(n) ? n : undefined;
}

function bootTimeMs(root = "/proc"): number | undefined {
  try {
    const b = /^btime\s+(\d+)/m.exec(fs.readFileSync(path.join(root, "stat"), "utf8"))?.[1];
    return b === undefined ? undefined : Number(b) * 1000;
  } catch {
    return undefined;
  }
}


export interface HostProcOpts {
  root?: string;
  machineIdFile?: string;
}

const LINUX_PID_DOMAIN = /^linux:[0-9a-f]{32}:pid:\[\d+\]$/;

export function hostProcStartEpochMs(text: string, o: HostProcOpts = {}): number | undefined {
  if (/^\d{1,15}$/.test(text)) {
    const boot = bootTimeMs(o.root);
    return boot === undefined ? undefined : boot + (Number(text) / USER_HZ) * 1000;
  }
  const m = LSTART.exec(text.replace(/\s+/g, " ").trim());
  if (!m) return undefined;
  const mon = MONTHS.indexOf(m[1]!);
  if (mon < 0) return undefined;
  return Date.UTC(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
}

export function ownPidDomain(o: HostProcOpts = {}): string | undefined {
  try {
    const id = fs.readFileSync(o.machineIdFile ?? "/etc/machine-id", "utf8").trim();
    const ns = fs.readlinkSync(path.join(o.root ?? "/proc", "self", "ns", "pid"));
    const d = `linux:${id}:${ns}`;
    return LINUX_PID_DOMAIN.test(d) ? d : undefined;
  } catch {
    return undefined;
  }
}

export const IDENTITY_TOLERANCE_MS = 2000;

export function registryProcessMatch(
  e: { procStart?: string; pidDomain?: string },
  p: { startEpochMs?: number },
  o: HostProcOpts = {},
): "same" | "different" | "unknown" {
  if (e.pidDomain?.startsWith("linux:") && e.pidDomain !== ownPidDomain(o)) return "unknown";
  const a = e.procStart !== undefined ? hostProcStartEpochMs(e.procStart, o) : undefined;
  const b = p.startEpochMs;
  if (a === undefined || b === undefined || !Number.isFinite(b)) return "unknown";
  return Math.abs(a - b) <= IDENTITY_TOLERANCE_MS ? "same" : "different";
}

export function processIdentity(
  e: { procStart?: string; pidDomain?: string },
  p: { alive: boolean; startEpochMs?: number; exe?: string },
  o: HostProcOpts = {},
): "same" | "dead" | "unverifiable" {
  if (!p.alive) return "dead";
  if (registryProcessMatch(e, p, o) !== "same") return "unverifiable";
  if (!isHostExecutable(p.exe)) return "unverifiable";
  return "same";
}

export function readProcLinux(pid: number, root = "/proc"): ProcInfo | undefined {
  try {
    const stat = fs.readFileSync(path.join(root, String(pid), "stat"), "utf8");
    const ticks = procStartTicks(stat);
    const btime = /^btime\s+(\d+)/m.exec(fs.readFileSync(path.join(root, "stat"), "utf8"))?.[1];
    const exe = linuxExe(pid, root);
    const epoch =
      ticks !== undefined && btime !== undefined
        ? (Number(btime) + ticks / USER_HZ) * 1000
        : undefined;
    const start = epoch !== undefined ? new Date(epoch).toUTCString() : undefined;
    return {
      alive: true,
      ...(start ? { start, startEpochMs: epoch } : {}),
      ...(exe ? { exe } : {}),
    };
  } catch {
    return undefined;
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LSTART = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})$/;
function etimeMs(text: string): number | undefined {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return undefined;
  const [d, h, mi, s] = [m[1], m[2], m[3], m[4]].map((x) => (x === undefined ? 0 : Number(x))) as [
    number,
    number,
    number,
    number,
  ];
  return (((d * 24 + h) * 60 + mi) * 60 + s) * 1000;
}
const PS_CROSS_CHECK_MS = 3000;

export function parsePsUtc(lstart: string, etime: string, nowMs: number): number | undefined {
  const m = LSTART.exec(lstart.replace(/\s+/g, " ").trim());
  const el = etimeMs(etime);
  if (!m || el === undefined) return undefined;
  const mon = MONTHS.indexOf(m[1]!);
  if (mon < 0) return undefined;
  const t = Date.UTC(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  return Math.abs(nowMs - el - t) <= PS_CROSS_CHECK_MS ? t : undefined;
}

function linuxExe(pid: number, root: string): string | undefined {
  try {
    const t = fs.readlinkSync(path.join(root, String(pid), "exe")).replace(/ \(deleted\)$/, "");
    return t.startsWith("/") ? t : undefined;
  } catch {
    return undefined;
  }
}

export const isClaudeExecutable = (exe: string | undefined): boolean =>
  exe !== undefined && /claude/i.test(exe);
export const isHostExecutable = (exe: string | undefined): boolean =>
  exe !== undefined &&
  (isClaudeExecutable(exe) || /^(node|bun)(\.exe)?$/i.test(path.basename(exe)));

const LSOF = "/usr/sbin/lsof";

export function parseLsofExes(out: string): Map<number, string> {
  const r = new Map<number, string>();
  let pid: number | undefined;
  let comm: string | undefined;
  let done = false;
  for (const line of out.split("\n")) {
    const k = line[0];
    const v = line.slice(1);
    if (k === "p") {
      pid = Number(v);
      comm = undefined;
      done = false;
    } else if (k === "c") comm = v;
    else if (k === "n" && pid !== undefined && !done) {
      done = true;
      const base = path.basename(v);
      if (v.startsWith("/") && comm && base.startsWith(comm)) r.set(pid, v);
    }
  }
  return r;
}

export function executablePaths(
  pids: readonly number[],
  o: {
    platform?: NodeJS.Platform;
    root?: string;
    lsof?: (pids: readonly number[]) => string | undefined;
  } = {},
): Map<number, string> {
  const want = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
  const r = new Map<number, string>();
  if (want.length === 0) return r;
  const plat = o.platform ?? process.platform;
  if (plat === "linux") {
    for (const p of want) {
      const e = linuxExe(p, o.root ?? "/proc");
      if (e) r.set(p, e);
    }
    return r;
  }
  if (plat !== "darwin" && !o.lsof) return r;
  const out = (o.lsof ?? runLsof)(want);
  return out === undefined ? r : parseLsofExes(out);
}
export const executablePath = (
  pid: number,
  o: Parameters<typeof executablePaths>[1] = {},
): string | undefined => executablePaths([pid], o).get(pid);

function runLsof(pids: readonly number[]): string | undefined {
  try {
    return execFileSync(
      LSOF,
      ["-w", "-n", "-P", "-a", "-p", pids.join(","), "-d", "txt", "-F", "pcn"],
      {
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
  } catch (e) {
    const so = (e as { stdout?: unknown }).stdout;
    return typeof so === "string" && so.length > 0 ? so : undefined;
  }
}

function readPs(pid: number): ProcInfo | undefined {
  try {
    const out = execFileSync("ps", ["-o", "etime=", "-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, TZ: "UTC0", LC_ALL: "C" },
    }).trim();
    const now = Date.now();
    const m = /^(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s*$/.exec(out);
    if (!m) return undefined;
    const epoch = parsePsUtc(m[2]!, m[1]!, now);
    const exe = keptExecutable(pid, epoch, (p) => executablePath(p));
    return {
      alive: true,
      ...(epoch !== undefined ? { start: new Date(epoch).toUTCString(), startEpochMs: epoch } : {}),
      ...(exe ? { exe } : {}),
    };
  } catch {
    return undefined;
  }
}

const EXE_MAX = 512;
const exes = new Map<string, string>();

export function forgetProcessIdentities(): void {
  exes.clear();
}

export function keptExecutable(
  pid: number,
  startEpochMs: number | undefined,
  read: (pid: number) => string | undefined,
): string | undefined {
  if (startEpochMs === undefined) return read(pid);
  const k = `${pid}:${startEpochMs}`;
  const had = exes.get(k);
  if (had !== undefined) return had;
  const e = read(pid);
  if (e !== undefined) {
    if (exes.size >= EXE_MAX) exes.delete(exes.keys().next().value!);
    exes.set(k, e);
  }
  return e;
}

export function processInfo(
  pid: number,
  o: { platform?: NodeJS.Platform; root?: string; ps?: (pid: number) => ProcInfo | undefined } = {},
): ProcInfo {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return { alive: false };
  }
  const plat = o.platform ?? process.platform;
  if (plat === "linux") {
    const p = readProcLinux(pid, o.root);
    if (p?.start) return p;
  }
  return (o.ps ?? readPs)(pid) ?? { alive: true };
}

export const canReadProcessStart = (o: Parameters<typeof processInfo>[1] = {}): boolean =>
  processInfo(process.pid, o).start !== undefined;

export function listCommands(
  o: {
    platform?: NodeJS.Platform;
    root?: string;
    ps?: () => string[] | undefined;
  } = {},
): string[] | undefined {
  const plat = o.platform ?? process.platform;
  if (plat === "linux") {
    const root = o.root ?? "/proc";
    try {
      const out: string[] = [];
      for (const d of fs.readdirSync(root)) {
        if (!/^\d+$/.test(d)) continue;
        try {
          const c = fs
            .readFileSync(path.join(root, d, "cmdline"), "utf8")
            .split("\0")
            .join(" ")
            .trim();
          if (c) out.push(c);
        } catch {
        }
      }
      if (out.length > 0) return out;
    } catch {
    }
  }
  if (o.ps) return o.ps();
  try {
    return execFileSync("ps", ["-axo", "command="], {
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    }).split("\n");
  } catch {
    return undefined;
  }
}

export interface ProcRow {
  pid: number;
  args: string;
  argv?: string[];
  exe?: string;
}

export function listProcesses(
  wantExe: (r: ProcRow) => boolean,
  o: {
    platform?: NodeJS.Platform;
    root?: string;
    ps?: () => string | undefined;
    lsof?: (pids: readonly number[]) => string | undefined;
    uid?: number;
  } = {},
): ProcRow[] | undefined {
  const plat = o.platform ?? process.platform;
  const rows: ProcRow[] = [];
  if (plat === "linux" && !o.ps) {
    const root = o.root ?? "/proc";
    try {
      for (const d of fs.readdirSync(root)) {
        if (!/^\d+$/.test(d)) continue;
        try {
          const argv = fs
            .readFileSync(path.join(root, d, "cmdline"), "utf8")
            .split("\0")
            .filter((x, i, a) => !(i === a.length - 1 && x === ""));
          if (argv.length) rows.push({ pid: Number(d), args: argv.join(" "), argv });
        } catch {
        }
      }
    } catch {
      return undefined;
    }
  } else {
    let out: string | undefined;
    try {
      const uid = o.uid ?? process.getuid?.() ?? 0;
      out = o.ps
        ? o.ps()
        : execFileSync("ps", ["-ww", "-U", String(uid), "-o", "pid=", "-o", "command="], {
            encoding: "utf8",
            timeout: 5000,
            maxBuffer: 16 * 1024 * 1024,
            stdio: ["ignore", "pipe", "ignore"],
          });
    } catch {
      return undefined;
    }
    if (out === undefined) return undefined;
    for (const line of out.split("\n")) {
      const m = /^\s*(\d+) (.*)$/.exec(line);
      if (m) rows.push({ pid: Number(m[1]), args: m[2]! });
    }
  }
  const want = rows.filter(wantExe);
  if (want.length) {
    const exes = executablePaths(
      want.map((r) => r.pid),
      { platform: plat, ...(o.root ? { root: o.root } : {}), ...(o.lsof ? { lsof: o.lsof } : {}) },
    );
    for (const r of want) {
      const e = exes.get(r.pid);
      if (e) r.exe = e;
    }
  }
  return rows;
}

export function startedInsideClaude(
  pid: number,
  o: { platform?: NodeJS.Platform; root?: string; ps?: (args: readonly string[]) => string } = {},
): boolean | undefined {
  const plat = o.platform ?? process.platform;
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (plat === "linux") {
    try {
      const env = fs.readFileSync(path.join(o.root ?? "/proc", String(pid), "environ"), "latin1");
      return env.split("\0").includes(MARKER);
    } catch {
      return undefined;
    }
  }
  if (plat !== "darwin") return undefined;
  const ps =
    o.ps ??
    ((args: readonly string[]) =>
      execFileSync("/bin/ps", args, {
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      }));
  try {
    const plain = ps(["-ww", "-o", "command=", "-p", String(pid)]).replace(/\n+$/, "");
    const withEnv = ps(["-E", "-ww", "-o", "command=", "-p", String(pid)]).replace(/\n+$/, "");
    if (!plain || !withEnv.startsWith(plain)) return undefined;
    const env = withEnv.slice(plain.length);
    if (!env.trim()) return undefined;
    return env.split(" ").includes(MARKER);
  } catch {
    return undefined;
  }
}

const MARKER = "CLAUDE_CODE_CHILD_SESSION=1";
