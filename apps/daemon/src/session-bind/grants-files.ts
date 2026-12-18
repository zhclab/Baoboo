// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";

export function fsyncFile(file: string): void {
  const fd = fs.openSync(file, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
export function fsyncDir(dir: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, "r");
    fs.fsyncSync(fd);
  } catch {
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
export function writeDurable(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fsyncFile(tmp);
  fs.renameSync(tmp, file);
  fsyncDir(path.dirname(file));
}
export function writeNext(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  fsyncFile(file);
}

export function readTextOrUnreadable(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return "\u0000unreadable";
  }
}

export const LOCK_STALE_MS = 120_000;

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export function withFileLock<T>(
  lock: string,
  o: { now: () => number; waitMs: number; busy: string },
  f: () => T,
): T {
  const r = lockedRun(lock, o, f, noWait > 0 ? 0 : o.waitMs);
  if (r === LOCK_BUSY) throw new Error(o.busy);
  return r;
}

export const LOCK_BUSY: unique symbol = Symbol("lock busy");

export interface LockWaiter {
  since?: number;
  over?: boolean;
}

export function tryFileLock<T>(
  lock: string,
  o: { now: () => number; waitMs: number },
  f: () => T,
  waiter?: LockWaiter,
): T | typeof LOCK_BUSY | typeof LOCK_WAIT_OVER {
  const r = lockedRun(lock, o, f, 0);
  if (r !== LOCK_BUSY || !waiter) return r;
  const t = o.now();
  waiter.since ??= t;
  return waiter.over || t - waiter.since > o.waitMs ? LOCK_WAIT_OVER : LOCK_BUSY;
}
export const LOCK_WAIT_OVER: unique symbol = Symbol("lock busy, wait over");

export async function withFileLockAsync<T>(
  lock: string,
  o: { now: () => number; waitMs: number; busy: string },
  f: () => T,
  onBusy: () => T = () => {
    throw new Error(o.busy);
  },
): Promise<T> {
  const until = Date.now() + o.waitMs;
  for (;;) {
    const r = lockedRun(lock, o, f, 0);
    if (r !== LOCK_BUSY) return r;
    if (Date.now() > until) return onBusy();
    await new Promise((res) => setTimeout(res, 25));
  }
}

export const CHECK_BOUND_MS = 15_000;
export async function untilChecked<T>(
  check: (waiter: LockWaiter) => T | "busy",
  boundMs = CHECK_BOUND_MS,
): Promise<T> {
  const waiter: LockWaiter = {};
  const end = Date.now() + boundMs;
  for (;;) {
    if (Date.now() >= end) waiter.over = true;
    const r = check(waiter);
    if (r !== "busy") return r;
    if (waiter.over) throw new Error("the lock wait is over and the check still said busy");
    await new Promise((res) => setTimeout(res, 25));
  }
}

export function withoutLockWait<T>(f: () => T): T {
  noWait++;
  try {
    return f();
  } finally {
    noWait--;
  }
}
let noWait = 0;

function lockedRun<T>(
  lock: string,
  o: { now: () => number },
  f: () => T,
  waitMs: number,
): T | typeof LOCK_BUSY {
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  const id = lockId(lock);
  const held = heldLocks.get(id);
  if (held && held.open > 0) {
    held.depth++;
    const open = held.open;
    held.open = 0;
    try {
      return f();
    } finally {
      held.depth--;
      held.open = open;
    }
  }
  const me = `${process.pid} ${o.now()} ${Math.random().toString(36).slice(2)}\n`;
  const tmp = `${lock}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, me, { mode: 0o600 });
  const deadline = Date.now() + waitMs;
  try {
    for (;;) {
      try {
        fs.linkSync(tmp, lock);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        if (lockIsStale(lock, o.now)) continue;
        if (Date.now() >= deadline) return LOCK_BUSY;
        sleepSync(25);
      }
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  heldLocks.set(id, { depth: 1, open: 0 });
  try {
    return f();
  } finally {
    heldLocks.delete(id);
    try {
      if (fs.readFileSync(lock, "utf8") === me) fs.unlinkSync(lock);
    } catch {
    }
  }
}

const heldLocks = new Map<string, { depth: number; open: number }>();

export function openForReentry<T>(lock: string, f: () => T): T {
  const held = heldLocks.get(lockId(lock));
  if (!held) throw new Error("the lock is not held here");
  held.open++;
  try {
    return f();
  } finally {
    held.open--;
  }
}
function lockId(lock: string): string {
  try {
    return path.join(fs.realpathSync(path.dirname(lock)), path.basename(lock));
  } catch {
    return path.resolve(lock);
  }
}

function lockIsStale(lock: string, now: () => number): boolean {
  let st: fs.Stats;
  let text: string;
  try {
    st = fs.statSync(lock);
    text = fs.readFileSync(lock, "utf8");
  } catch {
    return true;
  }
  const pid = Number(text.split(" ")[0]);
  let dead = false;
  if (Number.isSafeInteger(pid) && pid > 0 && text.endsWith("\n"))
    try {
      process.kill(pid, 0);
    } catch (k) {
      dead = (k as NodeJS.ErrnoException).code === "ESRCH";
    }
  const old = now() - st.mtimeMs > LOCK_STALE_MS;
  if (!dead && !old) return false;
  try {
    const again = fs.statSync(lock);
    if (again.ino === st.ino && again.mtimeMs === st.mtimeMs) fs.unlinkSync(lock);
  } catch {
  }
  return true;
}

export interface RecordPlace<R> {
  readonly name: string;
  read(): R | undefined;
  present?(): boolean;
  write(r: R): boolean;
}

export interface MarkFields {
  epoch: number;
  doc_sha256: string;
  rev_seq: number;
}

export function fileRecordPlace<R extends MarkFields>(
  file: string,
  schema: z.ZodType<R>,
  name: string,
  counters: readonly (keyof R)[] = [],
): RecordPlace<R> {
  return {
    name,
    present() {
      try {
        fs.lstatSync(file);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code !== "ENOENT";
      }
    },
    read() {
      try {
        const p = schema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
        return p.success ? p.data : undefined;
      } catch {
        return undefined;
      }
    },
    write(r) {
      try {
        const cur = this.read();
        if (cur) {
          if (cur.epoch > r.epoch) return false;
          if (cur.rev_seq > r.rev_seq) return false;
          if (cur.epoch === r.epoch && cur.doc_sha256 !== r.doc_sha256) return false;
          for (const c of counters) if ((cur[c] as number) > (r[c] as number)) return false;
        }
        writeDurable(file, JSON.stringify(schema.parse(r)) + "\n");
        return true;
      } catch {
        return false;
      }
    },
  };
}
