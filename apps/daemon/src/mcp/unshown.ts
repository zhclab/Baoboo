// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { Store } from "../core/store.js";

export interface Unshown {
  from: number;
  to: number;
}

const key = (chat: string): string => `unshown:${chat}`;

export function unshownOf(store: Store, chat: string): Unshown | undefined {
  const raw = store.getKv(key(chat));
  if (raw === undefined) return undefined;
  try {
    const v = JSON.parse(raw) as Partial<Unshown>;
    if (Number.isInteger(v.from) && Number.isInteger(v.to) && v.from! <= v.to!)
      return { from: v.from!, to: v.to! };
  } catch {
  }
  store.deleteKv(key(chat));
  return undefined;
}

function put(store: Store, chat: string, u: Unshown | undefined): void {
  if (u === undefined || u.from > u.to) store.deleteKv(key(chat));
  else store.setKv(key(chat), JSON.stringify(u));
}

export function noteLeftOut(store: Store, chat: string, readSeq: number, firstShown: number): void {
  if (firstShown <= readSeq + 1) return;
  const old = unshownOf(store, chat);
  const next = { from: readSeq + 1, to: firstShown - 1 };
  put(
    store,
    chat,
    old ? { from: Math.min(old.from, next.from), to: Math.max(old.to, next.to) } : next,
  );
}

export function noteRead(
  store: Store,
  chat: string,
  q: { after_seq?: number; before_seq?: number },
  seqs: number[],
  hasMore: boolean,
): void {
  const u = unshownOf(store, chat);
  if (u === undefined) return;
  const lo = seqs.length > 0 ? Math.min(...seqs) : undefined;
  const hi = seqs.length > 0 ? Math.max(...seqs) : undefined;
  if (q.after_seq !== undefined && q.before_seq === undefined) {
    const end = hasMore ? (hi ?? q.after_seq) : Number.MAX_SAFE_INTEGER;
    if (q.after_seq < u.from && end >= u.from) u.from = end + 1;
  } else if (q.after_seq === undefined) {
    const before = q.before_seq ?? Number.MAX_SAFE_INTEGER;
    const start = hasMore ? (lo ?? before) : 0;
    if (before > u.to && start <= u.to) u.to = start - 1;
  } else return;
  put(store, chat, u);
}

export function markableUpTo(store: Store, chat: string, target: number): number {
  const u = unshownOf(store, chat);
  return u === undefined || target < u.from ? target : u.from - 1;
}

export function noteReadPosition(store: Store, chat: string, readSeq: number): void {
  const u = unshownOf(store, chat);
  if (u === undefined) return;
  put(store, chat, { from: Math.max(u.from, readSeq + 1), to: u.to });
}
