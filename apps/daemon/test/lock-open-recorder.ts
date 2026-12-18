// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type BetterSqlite3 from "better-sqlite3";

export interface LockOpen {
  file: string;
  busyMs: number;
}

const opens: LockOpen[] = [];
const allOpens: LockOpen[] = [];

export async function recordingSqlite(importOriginal: () => Promise<unknown>): Promise<unknown> {
  const mod = (await importOriginal()) as { default: typeof BetterSqlite3 };
  const Real = mod.default;
  function Recording(file: unknown, opts?: BetterSqlite3.Options): BetterSqlite3.Database {
    if (typeof file === "string") allOpens.push({ file, busyMs: opts?.timeout ?? 5000 });
    if (typeof file === "string" && /\.lock(\.recover)?\.db$/.test(file))
      opens.push({ file, busyMs: opts?.timeout ?? 5000 });
    return new Real(file as string, opts);
  }
  Recording.prototype = Real.prototype;
  Object.setPrototypeOf(Recording, Real);
  return { ...mod, default: Recording };
}

export async function lockWaitsDuring<T>(
  f: () => T | Promise<T>,
  only?: (file: string) => boolean,
): Promise<{ r: T; opens: LockOpen[]; waits: LockOpen[] }> {
  const from = opens.length;
  const r = await f();
  const seen = opens.slice(from).filter((o) => !only || only(o.file));
  return { r, opens: seen, waits: seen.filter((o) => o.busyMs > 0) };
}

export async function sqliteOpensDuring<T>(
  f: () => T | Promise<T>,
): Promise<{ r: T; opens: LockOpen[]; waits: LockOpen[] }> {
  const from = allOpens.length;
  const r = await f();
  const seen = allOpens.slice(from);
  return { r, opens: seen, waits: seen.filter((o) => o.busyMs > 0) };
}

export interface ThreadSleep {
  ms: number;
}

export async function threadWaitsDuring<T>(
  f: () => T | Promise<T>,
  only?: (file: string) => boolean,
): Promise<{
  r: T;
  opens: LockOpen[];
  sleeps: ThreadSleep[];
  waits: Array<LockOpen | ThreadSleep>;
}> {
  const sleeps: ThreadSleep[] = [];
  const real = Atomics.wait;
  Atomics.wait = function recording(
    ...a: Parameters<typeof Atomics.wait>
  ): ReturnType<typeof Atomics.wait> {
    sleeps.push({ ms: a[3] ?? Number.POSITIVE_INFINITY });
    return real.apply(Atomics, a);
  } as typeof Atomics.wait;
  try {
    const { r, opens, waits } = await lockWaitsDuring(f, only);
    return { r, opens, sleeps, waits: [...waits, ...sleeps.filter((s) => s.ms > 0)] };
  } finally {
    Atomics.wait = real;
  }
}
