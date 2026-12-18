// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ApiError } from "../api/errors.js";

const KEY = "bind.pending_posts";
const MAX_AGE_MS = 24 * 3600_000;
const MAX_KEPT = 200;

export interface PendingPost {
  wake_id: string;
  path: "done" | "release";
  body: Record<string, unknown>;
  at: number;
  tries: number;
}

export interface PostStore {
  getKv(k: string): string | undefined | null;
  setKv(k: string, v: string): void;
}

export function readPending(store: PostStore): PendingPost[] {
  try {
    const j = JSON.parse(store.getKv(KEY) ?? "[]") as unknown;
    return Array.isArray(j) ? (j as PendingPost[]) : [];
  } catch {
    return [];
  }
}

function save(store: PostStore, list: PendingPost[]): void {
  try {
    store.setKv(KEY, JSON.stringify(list.slice(-MAX_KEPT)));
  } catch {
  }
}

export function keepPending(
  store: PostStore,
  p: Omit<PendingPost, "at" | "tries">,
  now: number,
): void {
  const list = readPending(store).filter((q) => !(q.wake_id === p.wake_id && q.path === p.path));
  list.push({ ...p, at: now, tries: 0 });
  save(store, list);
}

export function dropPending(store: PostStore, wakeId: string, path: PendingPost["path"]): void {
  const list = readPending(store);
  const left = list.filter((q) => !(q.wake_id === wakeId && q.path === path));
  if (left.length !== list.length) save(store, left);
}

export function isRefusal(err: unknown): boolean {
  return (
    err instanceof ApiError && err.fromServer && [400, 404, 409, 410, 422].includes(err.status)
  );
}

interface Runner {
  isRunning(wakeId: string): boolean;
}
const runners = new Set<WeakRef<Runner>>();
export function registerRunner(r: Runner): void {
  runners.add(new WeakRef(r));
}
function running(wakeId: string): boolean {
  for (const ref of [...runners]) {
    const r = ref.deref();
    if (!r) runners.delete(ref);
    else {
      try {
        if (r.isRunning(wakeId)) return true;
      } catch {
      }
    }
  }
  return false;
}

export async function flushPending(
  store: PostStore,
  send: (p: PendingPost) => Promise<unknown>,
  now: number,
  skip: (p: PendingPost) => boolean = () => false,
): Promise<number> {
  const list = readPending(store).filter((p) => !skip(p));
  if (list.length === 0) return 0;
  const done = new Set<PendingPost>();
  const tried = new Set<PendingPost>();
  for (const p of list) {
    if (now - p.at > MAX_AGE_MS) {
      done.add(p);
      continue;
    }
    if (p.path === "release" && running(p.wake_id)) {
      done.add(p);
      continue;
    }
    tried.add(p);
    try {
      await send(p);
      done.add(p);
    } catch (err) {
      if (isRefusal(err))
        done.add(p);
      else break;
    }
  }
  const current = readPending(store);
  const key = (q: PendingPost): string => `${q.path}:${q.wake_id}`;
  const doneKeys = new Set([...done].map(key));
  const triedKeys = new Set([...tried].map(key));
  save(
    store,
    current
      .filter((q) => !doneKeys.has(key(q)))
      .map((q) => (triedKeys.has(key(q)) ? { ...q, tries: q.tries + 1 } : q)),
  );
  return done.size;
}

export function sendKept(
  api: {
    request(m: "POST", p: string, o: { body: unknown; maxRetries: number }): Promise<unknown>;
  },
  p: PendingPost,
): Promise<unknown> {
  const o = { body: p.body, maxRetries: 0 };
  return p.path === "done"
    ? api.request("POST", `/v1/wakes/${p.wake_id}/done`, o)
    : api.request("POST", `/v1/wakes/${p.wake_id}/release`, o);
}

const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 5 * 60_000;
const timers = new WeakMap<object, NodeJS.Timeout>();

function scheduleReleaseFlush(
  api: Parameters<typeof sendKept>[0],
  store: PostStore,
  delayMs: number,
  minMs: number,
): void {
  if (timers.has(store)) return;
  const t = setTimeout(() => {
    timers.delete(store);
    void flushPending(
      store,
      (p) => sendKept(api, p),
      Date.now(),
      (p) => p.path !== "release",
    )
      .catch(() => 0)
      .then(() => {
        if (readPending(store).some((p) => p.path === "release"))
          scheduleReleaseFlush(api, store, Math.min(RETRY_MAX_MS, delayMs * 2), minMs);
      });
  }, delayMs);
  t.unref?.();
  timers.set(store, t);
}

export async function releaseOrKeep(
  api: Parameters<typeof sendKept>[0],
  store: PostStore | undefined,
  wakeId: string,
  reason: string,
  now: number = Date.now(),
  retryMs: number = RETRY_MIN_MS,
): Promise<void> {
  const body = { v: 1, reason };
  try {
    await sendKept(api, { wake_id: wakeId, path: "release", body, at: now, tries: 0 });
  } catch (err) {
    if (store && !isRefusal(err)) {
      keepPending(store, { wake_id: wakeId, path: "release", body }, now);
      scheduleReleaseFlush(api, store, retryMs, retryMs);
    }
    return;
  }
  if (store)
    await flushPending(
      store,
      (p) => sendKept(api, p),
      now,
      (p) => p.path !== "release",
    ).catch(() => 0);
}
