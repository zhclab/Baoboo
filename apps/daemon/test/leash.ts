// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptions,
  type SpawnOptionsWithStdioTuple,
  type StdioNull,
  type StdioPipe,
  spawn,
} from "node:child_process";
import type { Readable, Writable } from "node:stream";

export const LEASH_MAX_MS = 600_000;

const WATCH_SH = `END=$1; G=$2; W=$3; T=$4
while :; do
  for p in $W; do kill -0 "$p" 2>/dev/null || break 2; done
  [ "$(date +%s)" -ge "$END" ] && break
  any=0; for t in $T; do kill -0 "$t" 2>/dev/null && any=1; kill -0 -- "-$t" 2>/dev/null && any=1; done
  [ $any = 0 ] && exit 0
  sleep 1
done
for t in $T; do kill -TERM -- "-$t" 2>/dev/null; kill -TERM "$t" 2>/dev/null; done
sleep "$G"
for t in $T; do kill -KILL -- "-$t" 2>/dev/null; kill -KILL "$t" 2>/dev/null; done
`;

function okPid(p: unknown): p is number {
  return typeof p === "number" && Number.isInteger(p) && p > 1;
}

export function defaultWatch(): number[] {
  const owner = Number(process.env.BAOBOO_TEST_RUN_OWNER);
  return [process.pid, ...(okPid(owner) ? [owner] : [])];
}

export function leashPids(o: {
  pids: readonly (number | undefined)[];
  watch?: readonly number[];
  maxMs?: number;
  graceMs?: number;
}): number | undefined {
  const targets = o.pids.filter(okPid);
  if (targets.length === 0) return undefined;
  const watch = (o.watch ?? defaultWatch()).filter(okPid);
  const end = Math.floor((Date.now() + (o.maxMs ?? LEASH_MAX_MS)) / 1000) + 1;
  const grace = Math.max(0, Math.ceil((o.graceMs ?? 2000) / 1000));
  const w = spawn(
    "/bin/sh",
    ["-c", WATCH_SH, "leash", String(end), String(grace), watch.join(" "), targets.join(" ")],
    {
      detached: true,
      stdio: "ignore",
    },
  );
  w.on("error", () => undefined);
  w.unref();
  return w.pid;
}

type Leash = { watch?: readonly number[]; maxMs?: number; graceMs?: number };

export function spawnLeashed(
  cmd: string,
  args: readonly string[],
  opts: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>,
  leash?: Leash,
): ChildProcessByStdio<Writable, Readable, Readable>;
export function spawnLeashed(
  cmd: string,
  args: readonly string[],
  opts: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>,
  leash?: Leash,
): ChildProcessByStdio<null, Readable, Readable>;
export function spawnLeashed(
  cmd: string,
  args: readonly string[],
  opts?: SpawnOptions,
  leash?: Leash,
): ChildProcess;
export function spawnLeashed(
  cmd: string,
  args: readonly string[],
  opts: SpawnOptions = {},
  leash: Leash = {},
): ChildProcess {
  const child = spawn(cmd, [...args], { ...opts, detached: true });
  leashPids({ pids: [child.pid], ...leash });
  return child;
}

export function loopGuard(starterPid: number = process.pid, maxSeconds = 600): string {
  if (!okPid(starterPid) || !Number.isFinite(maxSeconds))
    throw new Error("loopGuard: bad starter or limit");
  return `S=${starterPid}; E=$(( $(date +%s) + ${Math.ceil(maxSeconds)} )); alive() { kill -0 $S 2>/dev/null && [ "$(date +%s)" -lt "$E" ]; }`;
}

export function nodeLeash(starterPid: number = process.pid, maxMs = LEASH_MAX_MS): string {
  if (!okPid(starterPid)) throw new Error("nodeLeash: bad starter");
  return `setInterval(()=>{try{process.kill(${starterPid},0)}catch{process.exit(0)}},1000);setTimeout(()=>process.exit(0),${Math.ceil(maxMs)}).unref();`;
}
