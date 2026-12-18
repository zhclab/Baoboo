// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { forgetRunGroup, recordRunGroup } from "./run-groups.js";
import { spawn, spawnSync } from "../core/host-spawn.js";

export interface RunOptions {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdin?: string;
  timeoutMs: number;
  killGraceMs?: number;
  maxBytes?: number;
  onLine?: (stream: "stdout" | "stderr", line: string) => void;
  onLeaderExit?: (info: { code: number | null; signal: NodeJS.Signals | null }) => void;
  waitForTree?: boolean;
  backstopMs?: number;
  armTimeout?: (fire: () => void, ms: number) => () => void;
  signals?: { alive(pid: number): boolean; kill(pid: number, signal: NodeJS.Signals): void };
}

export const BACKSTOP_MS = 5000;
const REKILL_MS = 250;
export const runBoundMs = (
  timeoutMs: number,
  killGraceMs = 3000,
  backstopMs = BACKSTOP_MS,
): number => timeoutMs + killGraceMs + backstopMs;

export interface RunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  stdout: string;
  stderr: string;
  durationMs: number;
  outlivedMs?: number;
  leftover?: boolean;
  abandoned?: boolean;
  abandonedMembers?: string[];
}

export function groupMembers(pgid: number): string[] | null {
  try {
    const r = spawnSync("ps", ["-A", "-o", "pid=,pgid=,stat=,comm="], {
      encoding: "utf8",
      timeout: 2000,
    });
    if (r.error || r.status !== 0) return null;
    return (r.stdout ?? "")
      .split("\n")
      .map((l) => l.trim().split(/\s+/))
      .filter((f) => f.length >= 4 && Number(f[1]) === pgid)
      .map((f) => `${f[0]} ${f[2]} ${f.slice(3).join(" ")}`);
  } catch {
    return null;
  }
}

const zombie = (member: string): boolean => /^\d+ Z/.test(member);

export interface RunHandle {
  result: Promise<RunResult>;
  cancel(graceMs?: number): void;
  readonly pid: number | undefined;
  tree?: Promise<void>;
}

class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private readonly max: number) {}
  push(b: Buffer): void {
    this.chunks.push(b);
    this.size += b.length;
    while (this.size > this.max && this.chunks.length > 1) this.size -= this.chunks.shift()!.length;
    if (this.size > this.max && this.chunks.length === 1) {
      this.chunks[0] = this.chunks[0]!.subarray(this.chunks[0]!.length - this.max);
      this.size = this.max;
    }
  }
  toString(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

const ordinaryPid = (pid: number): boolean => Number.isSafeInteger(pid) && pid > 1;

export function killGroup(pid: number, signal: NodeJS.Signals): void {
  if (!ordinaryPid(pid)) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
    }
  }
}

export function groupAlive(pid: number): boolean {
  if (!ordinaryPid(pid)) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const liveGroups = new Set<number>();
let exitHook = false;

export function runningGroups(): number[] {
  return [...liveGroups];
}

export async function settleRunningGroups(graceMs = 3_500): Promise<void> {
  const until = Date.now() + graceMs;
  const left = (): number[] => [...liveGroups].filter((g) => groupAlive(g));
  while (left().length > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  const rest = left();
  if (rest.length === 0) return;
  for (const g of rest) killGroup(g, "SIGKILL");
  const after = Date.now() + 1_000;
  while (left().length > 0 && Date.now() < after) await new Promise((r) => setTimeout(r, 50));
}

export function trackGroup(pid: number | undefined): void {
  if (pid !== undefined && ordinaryPid(pid)) listGroup(pid);
}
export function untrackGroup(pid: number | undefined): void {
  if (pid !== undefined) {
    liveGroups.delete(pid);
    forgetRunGroup(pid);
  }
}

function listGroup(pid: number): void {
  liveGroups.add(pid);
  recordRunGroup(pid);
  if (exitHook) return;
  exitHook = true;
  process.once("exit", () => {
    for (const g of liveGroups) killGroup(g, "SIGKILL");
  });
}

const SETTLE_QUIET_MS = 500;
const SETTLE_MAX_MS = 2_000;

export function startProcess(o: RunOptions): RunHandle {
  const started = Date.now();
  const max = o.maxBytes ?? 8 * 1024 * 1024;
  const out = new Tail(max);
  const err = new Tail(max);
  let timedOut = false;
  let cancelled = false;
  let killTimer: NodeJS.Timeout | undefined;
  let backstop: NodeJS.Timeout | undefined;
  let rekill: NodeJS.Timeout | undefined;
  let abandoned = false;
  let abandonedMembers: string[] | undefined;
  const alive = o.signals?.alive ?? groupAlive;
  const signal = o.signals?.kill ?? killGroup;

  const child = spawn(o.command, o.args, {
    cwd: o.cwd,
    env: o.env,
    stdio: [o.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    detached: true,
  });
  const pid = child.pid;
  if (pid !== undefined && ordinaryPid(pid)) listGroup(pid);

  const kill = (graceMs?: number): void => {
    if (pid === undefined || done) return;
    signal(pid, "SIGTERM");
    killTimer ??= setTimeout(
      () => {
        signal(pid, "SIGKILL");
        rekill ??= setInterval(() => {
          if (done) return clearInterval(rekill);
          if (alive(pid)) signal(pid, "SIGKILL");
        }, REKILL_MS);
        backstop ??= setTimeout(
          () =>
            setImmediate(() => {
              if (done) return;
              if (exitedAt !== undefined && !alive(pid)) return;
              const members = pid !== undefined ? groupMembers(pid) : null;
              if (members !== null && members.every(zombie)) return finish(true);
              abandoned = true;
              abandonedMembers = members ?? ["(ps could not list the group)"];
              finish();
            }),
          o.backstopMs ?? BACKSTOP_MS,
        );
      },
      graceMs ?? o.killGraceMs ?? 3000,
    );
  };
  const onTimeout = (): void => {
    if (done) return;
    timedOut = true;
    kill();
  };
  const disarm = o.armTimeout
    ? o.armTimeout(onTimeout, o.timeoutMs)
    : (
        (t) => () =>
          clearTimeout(t)
      )(setTimeout(onTimeout, o.timeoutMs));

  const lines = (stream: "stdout" | "stderr") => {
    let buf = "";
    return (b: Buffer): void => {
      if (!o.onLine) return;
      buf += b.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          o.onLine(stream, line);
        } catch {
        }
      }
      if (buf.length > max) buf = buf.slice(-max);
    };
  };
  const outLine = lines("stdout");
  const errLine = lines("stderr");
  let chunks = 0;
  child.stdout?.on("data", (b: Buffer) => {
    chunks++;
    out.push(b);
    outLine(b);
  });
  child.stderr?.on("data", (b: Buffer) => {
    chunks++;
    err.push(b);
    errLine(b);
  });
  if (o.stdin !== undefined && child.stdin) {
    child.stdin.on("error", () => undefined);
    child.stdin.end(o.stdin);
  }

  let treeDone!: () => void;
  const tree = new Promise<void>((r) => (treeDone = r));
  let resolveResult!: (r: RunResult) => void;
  const result = new Promise<RunResult>((r) => (resolveResult = r));
  let resolved = false;
  let done = false;
  let spawnError: string | undefined;
  let exitedAt: number | undefined;
  let exit: { code: number | null; signal: NodeJS.Signals | null } = { code: null, signal: null };
  let sawMembers = false;
  let poll: NodeJS.Timeout | undefined;

  const snapshot = (extra: Partial<RunResult>): RunResult => ({
    exitCode: exit.code,
    signal: exit.signal,
    timedOut,
    cancelled,
    ...(spawnError ? { spawnError } : {}),
    stdout: out.toString(),
    stderr: err.toString(),
    durationMs: Date.now() - started,
    ...(exitedAt !== undefined && Date.now() - exitedAt > 600
      ? { outlivedMs: Date.now() - exitedAt }
      : {}),
    leftover: sawMembers,
    ...(abandoned ? { abandoned: true, abandonedMembers: abandonedMembers ?? [] } : {}),
    ...extra,
  });

  function finish(onlyZombies = false): void {
    if (done) return;
    done = true;
    if (pid !== undefined) untrackGroup(pid);
    disarm();
    clearTimeout(killTimer);
    clearTimeout(backstop);
    clearInterval(rekill);
    clearInterval(poll);
    if (pid !== undefined && !onlyZombies && alive(pid)) {
      sawMembers = true;
      signal(pid, "SIGKILL");
    }
    treeDone();
    if (!resolved) {
      resolved = true;
      resolveResult(snapshot({}));
    }
  }
  let settleUntil: number | undefined;
  const settle = (): void => {
    if (settleUntil === undefined) {
      settleUntil = Date.now() + SETTLE_MAX_MS;
      disarm();
    }
    const mark = chunks;
    const t = setTimeout(
      () => {
        setImmediate(() => {
          if (done) return;
          if (chunks !== mark && Date.now() < settleUntil!) return settle();
          finish();
        });
      },
      Math.max(1, Math.min(SETTLE_QUIET_MS, settleUntil - Date.now())),
    );
    t.unref();
  };

  child.on("error", (e) => {
    spawnError = e.message;
    finish();
  });
  child.on("close", (code, signal) => {
    if (exitedAt === undefined) exit = { code, signal };
    if (
      o.waitForTree &&
      pid !== undefined &&
      exitedAt !== undefined &&
      !timedOut &&
      !cancelled &&
      alive(pid)
    )
      return;
    if ((timedOut || cancelled) && pid !== undefined && alive(pid)) sawMembers = true;
    finish();
  });
  child.on("exit", (code, signal) => {
    exitedAt = Date.now();
    exit = { code, signal };
    if (pid === undefined || !alive(pid) || !o.waitForTree) return settle();
    sawMembers = true;
    try {
      o.onLeaderExit?.({ code, signal });
    } catch {
    }
    poll = setInterval(() => {
      if (done) return clearInterval(poll);
      if (!alive(pid)) {
        clearInterval(poll);
        sawMembers = timedOut || cancelled ? sawMembers : false;
        return settle();
      }
    }, 200);
  });

  return {
    result,
    pid,
    tree,
    cancel(graceMs) {
      if (done) return;
      cancelled = true;
      kill(graceMs);
    },
  };
}
