// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export interface EveryOptions {
  min?: number;
  count?: number;
}

const show = (x: unknown): string => {
  try {
    const s = JSON.stringify(x);
    return s === undefined ? String(x) : s.length > 300 ? `${s.slice(0, 300)}…` : s;
  } catch {
    return String(x);
  }
};

export function expectEvery<T>(
  list: readonly T[],
  pred: (x: T, i: number) => unknown,
  what: string,
  opts: EveryOptions = {},
): void {
  if (opts.count !== undefined && list.length !== opts.count)
    throw new Error(
      `${what}: expected exactly ${opts.count} item(s), got ${list.length}: ${show(list)}`,
    );
  const min = opts.min ?? 1;
  if (list.length < min)
    throw new Error(
      `${what}: expected at least ${min} item(s), got ${list.length} (an empty result proves nothing)`,
    );
  list.forEach((x, i) => {
    if (!pred(x, i)) throw new Error(`${what}: item ${i} fails: ${show(x)}`);
  });
}

export function nonEmpty<T>(list: readonly T[], what: string, min = 1): readonly T[] {
  if (list.length < min)
    throw new Error(
      `${what}: expected at least ${min} item(s), got ${list.length} (an empty result proves nothing)`,
    );
  return list;
}

export function everyOf<T>(
  list: readonly T[],
  pred: (x: T, i: number) => unknown,
  min = 1,
): boolean {
  return list.length >= min && list.every((x, i) => Boolean(pred(x, i)));
}
