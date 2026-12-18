// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFile } from "../../core/host-spawn.js";
import fs from "node:fs";

export const ANTHROPIC_TEAM_ID = "Q6L2SF6YDW";
export const CALLER_RETRY_MS = 200;
const TOOL_TIMEOUT_MS = 3_000;
export const CALLER_LSOF_MS = 30_000;

export interface ProgramIdentity {
  path: string;
  ino: number;
  mtimeMs: number;
}

export type CallerVerdict =
  | { kind: "ok"; program: ProgramIdentity; pid: number }
  | { kind: "mismatch"; why: string }
  | { kind: "cannot_tell"; why: string };

export interface CallerSeams {
  processTable(): Promise<Map<number, number> | undefined>;
  holders(port: number, serverPort: number): Promise<number[] | "error">;
  programOf(pid: number): Promise<string | undefined>;
  teamOf(program: string): Promise<string | undefined>;
  sleep(ms: number): Promise<void>;
}

export function descendantsOf(root: number, table: Map<number, number>): Set<number> {
  const out = new Set<number>([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of table)
      if (!out.has(pid) && out.has(ppid)) {
        out.add(pid);
        grew = true;
      }
  }
  return out;
}

export function identityOf(program: string): ProgramIdentity | undefined {
  try {
    const real = fs.realpathSync(program);
    const st = fs.statSync(real);
    return st.isFile() ? { path: real, ino: st.ino, mtimeMs: st.mtimeMs } : undefined;
  } catch {
    return undefined;
  }
}
export const sameProgram = (a: ProgramIdentity, b: ProgramIdentity): boolean =>
  a.path === b.path && a.ino === b.ino && a.mtimeMs === b.mtimeMs;

export async function findCaller(
  i: {
    rootPid: number;
    remotePort: number;
    serverPort: number;
    bound?: ProgramIdentity | undefined;
    teamId?: string;
  },
  seams: CallerSeams,
): Promise<CallerVerdict> {
  const once = async (): Promise<CallerVerdict> => {
    const holders = await seams.holders(i.remotePort, i.serverPort);
    if (holders === "error") return { kind: "cannot_tell", why: "connection_lookup_failed" };
    const others = holders.filter((p) => p !== process.pid);
    if (others.length === 0) return { kind: "cannot_tell", why: "no_caller" };
    const table = await seams.processTable();
    if (!table) return { kind: "cannot_tell", why: "process_table_failed" };
    const family = descendantsOf(i.rootPid, table);
    const pid = others.find((p) => family.has(p));
    if (pid === undefined) return { kind: "mismatch", why: "not_a_descendant" };
    if (others.some((p) => !family.has(p))) return { kind: "mismatch", why: "not_a_descendant" };
    const program = await seams.programOf(pid);
    const id = program ? identityOf(program) : undefined;
    if (!id) return { kind: "cannot_tell", why: "program_unknown" };
    const team = await seams.teamOf(id.path);
    if (team === undefined) return { kind: "mismatch", why: "not_signed" };
    if (team !== (i.teamId ?? ANTHROPIC_TEAM_ID)) return { kind: "mismatch", why: "other_team" };
    if (i.bound && !sameProgram(i.bound, id)) return { kind: "mismatch", why: "other_program" };
    return { kind: "ok", program: id, pid };
  };
  const first = await once();
  if (first.kind !== "cannot_tell") return first;
  await seams.sleep(CALLER_RETRY_MS);
  return once();
}

function run(
  cmd: string,
  args: string[],
  ms = TOOL_TIMEOUT_MS,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        timeout: ms,
        killSignal: "SIGKILL",
        maxBuffer: 8 * 1024 * 1024,
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" },
      },
      (err, stdout, stderr) =>
        resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}

const teamCache = new Map<string, string | undefined>();

export function systemCallerSeams(platform: NodeJS.Platform = process.platform): CallerSeams {
  return {
    async processTable() {
      const r = await run("/bin/ps", ["-A", "-o", "pid=,ppid="]);
      if (!r.ok) return undefined;
      const m = new Map<number, number>();
      for (const line of r.stdout.split("\n")) {
        const [a, b] = line.trim().split(/\s+/);
        if (a && b) m.set(Number(a), Number(b));
      }
      return m;
    },
    async holders(port, serverPort) {
      const lsof = fs.existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "/usr/bin/lsof";
      const r = await run(
        lsof,
        ["-nP", `-iTCP@127.0.0.1:${port}`, "-sTCP:ESTABLISHED", "-Fpn"],
        CALLER_LSOF_MS,
      );
      if (!r.ok && r.stdout.trim() !== "") return "error";
      if (!r.ok && r.stderr.trim() !== "") return "error";
      const out: number[] = [];
      let pid = 0;
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("p")) pid = Number(line.slice(1));
        else if (
          line.startsWith("n") &&
          line.slice(1) === `127.0.0.1:${port}->127.0.0.1:${serverPort}`
        )
          if (pid && !out.includes(pid)) out.push(pid);
      }
      return out;
    },
    async programOf(pid) {
      if (platform === "linux") {
        try {
          return fs.readlinkSync(`/proc/${pid}/exe`);
        } catch {
          return undefined;
        }
      }
      const lsof = fs.existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "/usr/bin/lsof";
      const r = await run(lsof, ["-a", "-p", String(pid), "-d", "txt", "-Fn"], CALLER_LSOF_MS);
      const p = r.stdout
        .split("\n")
        .find((l) => l.startsWith("n/"))
        ?.slice(1);
      return r.ok && p ? p : undefined;
    },
    async teamOf(program) {
      if (platform !== "darwin") return undefined;
      const id = identityOf(program);
      const key = id ? `${id.path}|${id.ino}|${id.mtimeMs}` : program;
      if (teamCache.has(key)) return teamCache.get(key);
      const v = await run("/usr/bin/codesign", ["--verify", "--strict", program]);
      let team: string | undefined;
      if (v.ok) {
        const d = await run("/usr/bin/codesign", ["-dv", program]);
        team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(d.stderr)?.[1];
      }
      teamCache.set(key, team);
      return team;
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}
