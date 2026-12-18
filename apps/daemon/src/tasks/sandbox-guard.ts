// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { execFile } from "../core/host-spawn.js";

export const SWEEP_BOUND_MS = 90_000;
export const LIST_ATTEMPT_MS = 30_000;
export const DISK_FLOOR_BYTES = 5 * 1024 ** 3;
export const DISK_GROWTH_BYTES = 2 * 1024 ** 3;
export const AI_TASK_SPACE_BYTES = 10 * 1024 ** 3;
export const DISK_POLL_MS = 5_000;

export interface ProcRow {
  pid: number;
  cwd?: string | undefined;
  args: string;
}

export interface ListOptions {
  deadline?: number;
  attemptMs?: number;
  now?: () => number;
  ps?: string;
  lsof?: string;
}

function runTool(
  cmd: string,
  args: string[],
  ms: number,
  exit1Ok: boolean,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ReturnType<typeof execFile> | undefined;
    const timer = setTimeout(
      () => {
        child?.kill("SIGKILL");
        settle(undefined);
      },
      Math.max(0, ms),
    );
    function settle(v: string | undefined) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    }
    try {
      child = execFile(
        cmd,
        args,
        { maxBuffer: 32 * 1024 * 1024, killSignal: "SIGKILL" },
        (err, out) => {
          const text = String(out ?? "");
          if (!err) return settle(text);
          const e = err as { code?: unknown; killed?: boolean; signal?: unknown };
          settle(
            exit1Ok && e.code === 1 && !e.killed && !e.signal && text.trim() ? text : undefined,
          );
        },
      );
    } catch {
      settle(undefined);
    }
  });
}

export async function listOwnProcesses(
  uid: number = process.getuid?.() ?? -1,
  o: ListOptions = {},
): Promise<ProcRow[] | undefined> {
  const now = o.now ?? Date.now;
  const deadline = o.deadline ?? now() + 2 * 2 * (o.attemptMs ?? LIST_ATTEMPT_MS);
  const run = async (cmd: string, args: string[], exit1Ok: boolean) => {
    for (let i = 0; i < 2; i++) {
      const left = deadline - now();
      if (left <= 0) return undefined;
      const out = await runTool(cmd, args, Math.min(o.attemptMs ?? LIST_ATTEMPT_MS, left), exit1Ok);
      if (out !== undefined) return out;
    }
    return undefined;
  };
  const ps = await run(o.ps ?? "/bin/ps", ["-U", String(uid), "-o", "pid=,args="], false);
  if (ps === undefined) return undefined;
  const rows = new Map<number, ProcRow>();
  for (const line of ps.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), args: m[2]! });
  }
  const lsof = await run(
    o.lsof ?? "/usr/sbin/lsof",
    ["-n", "-P", "-w", "-a", "-u", String(uid), "-d", "cwd", "-Fpn"],
    true,
  );
  if (lsof === undefined) return undefined;
  let pid = 0;
  for (const line of lsof.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) {
      const r = rows.get(pid);
      if (r) r.cwd = line.slice(1);
      else rows.set(pid, { pid, cwd: line.slice(1), args: "" });
    }
  }
  return [...rows.values()];
}

const under = (p: string, roots: readonly string[]): boolean =>
  roots.some((r) => p === r || p.startsWith(r.endsWith("/") ? r : `${r}/`));

export function taskProcesses(
  rows: readonly ProcRow[],
  roots: readonly string[],
  self = process.pid,
): ProcRow[] {
  const alias = roots.flatMap((r) =>
    /^\/private\/(var|tmp|etc)\//.test(r) ? [r, r.slice("/private".length)] : [r],
  );
  return rows.filter(
    (r) =>
      r.pid !== self &&
      r.pid > 1 &&
      ((r.cwd !== undefined && under(r.cwd, alias)) || alias.some((a) => r.args.includes(a))),
  );
}

export type SweepResult =
  | { ok: true; killed: number[]; sweeps: number }
  | { ok: false; reason: "cannot_list" | "survivors"; killed: number[]; left: number[] };

export async function sweepTaskProcesses(o: {
  roots: readonly string[];
  list?: (deadline: number) => Promise<ProcRow[] | undefined>;
  kill?: (pid: number) => void;
  boundMs?: number;
  pauseMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SweepResult> {
  const now = o.now ?? Date.now;
  const list = o.list ?? ((deadline: number) => listOwnProcesses(undefined, { deadline, now }));
  const kill =
    o.kill ??
    ((pid: number) => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
      }
    });
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const end = now() + (o.boundMs ?? SWEEP_BOUND_MS);
  const killed = new Set<number>();
  let clean = 0;
  let sweeps = 0;
  let last: ProcRow[] = [];
  while (now() < end) {
    sweeps++;
    const rows = await list(end);
    if (!rows) return { ok: false, reason: "cannot_list", killed: [...killed], left: [] };
    last = taskProcesses(rows, o.roots);
    if (last.length === 0) {
      if (++clean >= 2) return { ok: true, killed: [...killed], sweeps };
    } else {
      clean = 0;
      for (const r of last) {
        kill(r.pid);
        killed.add(r.pid);
      }
    }
    await sleep(o.pauseMs ?? 200);
  }
  return {
    ok: false,
    reason: last.length ? "survivors" : "cannot_list",
    killed: [...killed],
    left: last.map((r) => r.pid),
  };
}

export function freeBytes(dir: string): number {
  const s = fs.statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
}

export function treeBytes(dir: string, limit = 2_000_000): number | undefined {
  let total = 0;
  let n = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let es: string[];
    try {
      es = fs.readdirSync(d);
    } catch {
      return undefined;
    }
    for (const e of es) {
      if (++n > limit) return undefined;
      const p = path.join(d, e);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      total += st.blocks * 512;
      if (st.isDirectory() && !st.isSymbolicLink()) stack.push(p);
    }
  }
  return total;
}

export function watchDisk(o: {
  copy: string;
  startBytes: number;
  onOver: (grownBytes: number) => void;
  growth?: number;
  pollMs?: number;
  free?: (dir: string) => number;
  size?: (dir: string) => number | undefined;
}): () => void {
  const growth = o.growth ?? DISK_GROWTH_BYTES;
  const free = o.free ?? freeBytes;
  const size = o.size ?? treeBytes;
  const startFree = free(o.copy);
  let fired = false;
  const t = setInterval(() => {
    if (fired) return;
    try {
      if (startFree - free(o.copy) <= growth) return;
      const now = size(o.copy);
      const grown = now === undefined ? Number.POSITIVE_INFINITY : now - o.startBytes;
      if (grown > growth) {
        fired = true;
        o.onOver(grown);
      }
    } catch {
    }
  }, o.pollMs ?? DISK_POLL_MS);
  t.unref?.();
  return () => clearInterval(t);
}
