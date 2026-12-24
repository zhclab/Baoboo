// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { settleSwap } from "./swap-recovery.js";
import { updateFile } from "./replace-file.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SchemaDeps } from "./migrate/data-schema.js";
import { dataVersionOfRelease, readDataVersion } from "./migrate/data-version.js";

export const GRACE_MS = 10 * 60_000;
export const SURVIVE_MS = 2 * 60_000;
export const MAX_FAILED_STARTS = 3;
export const PREV_DIR_NAME = ".baoboo-cli-prev";
export const NOTES_MAX = 120;

export interface Pending {
  from: string;
  to: string;
  at: number;
  starts: number;
  crashes?: number;
  running_since?: number;
  survived_at?: number;
  online_at?: number;
  rollback_wanted?: boolean;
}

export interface LastUpdate {
  kind: "updated" | "rolled_back";
  version: string;
  line: string;
  at: number;
}

const pendingFile = (home: string): string => path.join(home, "update-pending.json");
const lastFile = (home: string): string => path.join(home, "last-update.json");
const autoFile = (home: string): string => path.join(home, "auto-update.json");

function readJson<T>(f: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return undefined;
  }
}
function writeJson(f: string, v: unknown): void {
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, JSON.stringify(v), { mode: 0o600 });
  } catch {
  }
}

export function liveCopyDir(url: string = import.meta.url): string {
  return path.resolve(path.dirname(fileURLToPath(url)), "..", "..");
}
export const prevCopyDir = (live: string): string => path.join(path.dirname(live), PREV_DIR_NAME);

export function cleanNotes(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > NOTES_MAX ? t.slice(0, NOTES_MAX - 1).trimEnd() + "…" : t;
}

export function updatedLine(version: string, notes?: string): string {
  return `Baoboo updated to ${version}.${notes ? ` ${notes}` : ""}`;
}
export const ROLLED_BACK_LINE =
  "The update didn't start well, so Baoboo went back to the earlier version.";
export const ROLLED_BACK_NO_SERVICE_LINE =
  "The update didn't start well, so the earlier version is back in place. To start it, run:\n  baoboo run";

export function recordInstalled(
  home: string,
  o: { from: string; to: string; notes?: string; now?: number },
): void {
  writeJson(pendingFile(home), {
    from: o.from,
    to: o.to,
    at: o.now ?? Date.now(),
    starts: 0,
  } satisfies Pending);
  const notes = cleanNotes(o.notes);
  writeJson(lastFile(home), {
    kind: "updated",
    version: o.to,
    line: updatedLine(o.to, notes),
    at: o.now ?? Date.now(),
  } satisfies LastUpdate);
}

export const readPending = (home: string): Pending | undefined =>
  readJson<Pending>(pendingFile(home));

const dropPending = (home: string): void => {
  try {
    fs.rmSync(pendingFile(home), { force: true });
  } catch {
  }
};

export type StartDecision =
  | { action: "none" }
  | { action: "watch"; pending: Pending }
  | { action: "rollback"; pending: Pending; why: "starts" };

export function onProgramStart(
  home: string,
  version: string,
  now: number = Date.now(),
): StartDecision {
  const p = readPending(home);
  if (!p) return { action: "none" };
  if (p.to !== version) {
    if (p.from === version || !fs.existsSync(prevCopyDir(liveCopyDir()))) dropPending(home);
    return { action: "none" };
  }
  if (p.rollback_wanted) return { action: "rollback", pending: p, why: "starts" };
  if (p.online_at || p.survived_at) return { action: "none" };
  let failed = p.starts;
  let survived: number | undefined;
  if (p.running_since !== undefined) {
    if (now - p.running_since < SURVIVE_MS) failed += 1;
    else survived = p.running_since + SURVIVE_MS;
  }
  if (survived !== undefined) {
    const ok: Pending = { ...p, survived_at: survived, starts: 0, running_since: now };
    writeJson(pendingFile(home), ok);
    return { action: "none" };
  }
  const next: Pending = { ...p, starts: failed, running_since: now };
  writeJson(pendingFile(home), next);
  if (failed >= MAX_FAILED_STARTS) return { action: "rollback", pending: next, why: "starts" };
  return { action: "watch", pending: next };
}

export function markCleanStop(home: string, version: string): void {
  const p = readPending(home);
  if (!p || p.to !== version || p.running_since === undefined) return;
  const { running_since: _drop, ...rest } = p;
  void _drop;
  writeJson(pendingFile(home), rest satisfies Pending);
}

export function markSurvived(home: string, version: string, now: number = Date.now()): boolean {
  const p = readPending(home);
  if (!p || p.to !== version || p.online_at || p.survived_at) return false;
  writeJson(pendingFile(home), { ...p, survived_at: now, starts: 0 } satisfies Pending);
  return true;
}

export function markOnline(home: string, version: string, now: number = Date.now()): boolean {
  const p = readPending(home);
  if (!p || p.to !== version || p.online_at) return false;
  writeJson(pendingFile(home), { ...p, online_at: now } satisfies Pending);
  return true;
}

export function noteEngineCrash(home: string, version: string): boolean {
  const p = readPending(home);
  if (!p || p.to !== version || p.online_at) return false;
  const crashes = (p.crashes ?? 0) + 1;
  const wanted = crashes >= MAX_FAILED_STARTS;
  writeJson(pendingFile(home), {
    ...p,
    crashes,
    ...(wanted ? { rollback_wanted: true } : {}),
  } satisfies Pending);
  return wanted;
}

export function confirmIfStable(
  home: string,
  now: number = Date.now(),
  live: string = liveCopyDir(),
): boolean {
  const p = readPending(home);
  const since = p?.online_at ?? p?.survived_at;
  if (!p || since === undefined || now - since < GRACE_MS) return false;
  try {
    fs.rmSync(prevCopyDir(live), { recursive: true, force: true });
  } catch {
  }
  dropPending(home);
  return true;
}

export function rollBack(
  home: string,
  p: Pending,
  now: number = Date.now(),
  live: string = liveCopyDir(),
  o: { restarts?: boolean } = {},
): boolean {
  const prev = prevCopyDir(live);
  const restarts = o.restarts !== false;
  if (!fs.existsSync(path.join(prev, "bin", "baoboo.mjs"))) {
    writeJson(lastFile(home), {
      kind: "rolled_back",
      version: p.from,
      line: "The update didn't start well, and the earlier version is no longer on this computer. To fix it, run:\n  baoboo update",
      at: now,
    } satisfies LastUpdate);
    return false;
  }
  const bad = `${live}.bad.${process.pid}`;
  try {
    fs.renameSync(live, bad);
  } catch {
    return false;
  }
  try {
    fs.renameSync(prev, live);
  } catch {
    try {
      fs.renameSync(bad, live);
    } catch {
    }
    return false;
  }
  try {
    fs.rmSync(bad, { recursive: true, force: true });
  } catch {
  }
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    updateFile(
      autoFile(home),
      (cur) => {
        let auto: Record<string, unknown> = {};
        try {
          if (cur !== undefined) auto = JSON.parse(cur) as Record<string, unknown>;
        } catch {
        }
        return {
          next: JSON.stringify({ ...auto, failed: { version: p.to, at: now } }),
          result: true,
        };
      },
      { newMode: 0o600 },
    );
  } catch {
  }
  dropPending(home);
  writeJson(lastFile(home), {
    kind: "rolled_back",
    version: p.from,
    line: restarts ? ROLLED_BACK_LINE : ROLLED_BACK_NO_SERVICE_LINE,
    at: now,
  } satisfies LastUpdate);
  return true;
}


type Say = (line: string) => void;

export async function guardStartup(o: {
  home: string;
  version: string;
  out: Say;
  service: boolean;
  restartExit: number;
  live?: string;
  now?: number;
  restore?: RestoreForRollback;
}): Promise<number | undefined> {
  settleSwap(o.live ?? liveCopyDir());
  const d = onProgramStart(o.home, o.version, o.now);
  if (d.action !== "rollback") return undefined;
  const r = await (o.restore ?? restoreDataForRollback)(o.home, d.pending.from, o.version);
  if (!r.ok) {
    o.out(r.line);
    return undefined;
  }
  if (!rollBack(o.home, d.pending, o.now, o.live, { restarts: o.service })) return undefined;
  o.out(o.service ? ROLLED_BACK_LINE : ROLLED_BACK_NO_SERVICE_LINE);
  return o.service ? o.restartExit : 0;
}

export type RestoreForRollback = (
  home: string,
  from: string,
  running: string,
) => Promise<{ ok: true } | { ok: false; line: string }>;

export const makeRestoreForRollback =
  (ctx: { env?: NodeJS.ProcessEnv; deps?: SchemaDeps } = {}): RestoreForRollback =>
  async (home, from, running) => {
    const want = dataVersionOfRelease(from);
    if (want === undefined) return { ok: true };
    const dv = readDataVersion(home, running);
    if (dv.kind === "absent" || (dv.kind === "ok" && dv.record.format <= want)) return { ok: true };
    const { restoreData } = await import("./migrate/data-schema.js");
    const r = await restoreData({
      home,
      version: from,
      ...(ctx.env ? { env: ctx.env } : {}),
      ...(ctx.deps ? { deps: ctx.deps } : {}),
    });
    if (r.code === 0) return { ok: true };
    return {
      ok: false,
      line: `The update didn't start well, but Baoboo could not put your data back for the earlier version, so it stays on this one. ${r.lines.join(" ").slice(0, 400)}`,
    };
  };
export const restoreDataForRollback: RestoreForRollback = makeRestoreForRollback();

export interface UpdateWatch {
  onFirstOnline(): void;
  onEngineCrash(): void;
  onCleanStop(): void;
  arm(): void;
  disarm(): void;
}

export function createUpdateWatch(o: {
  home: string;
  version: string;
  out: Say;
  service: boolean;
  stop: (how: "restart" | "stop") => void;
  live?: string;
  surviveMs?: number;
}): UpdateWatch {
  let t: NodeJS.Timeout | undefined;
  let c: NodeJS.Timeout | undefined;
  const watched = (): boolean => {
    const p = readPending(o.home);
    return !!p && p.to === o.version;
  };
  const survive = o.surviveMs ?? SURVIVE_MS;
  const rollbackNow = (): void => {
    const p = readPending(o.home);
    if (!p?.rollback_wanted) return;
    o.out(
      o.service
        ? "The update didn't start well. Baoboo restarts to go back to the earlier version."
        : "The update didn't start well. To go back to the earlier version, run:\n  baoboo run",
    );
    o.stop(o.service ? "restart" : "stop");
  };
  const afterProof = (): void => {
    clearTimeout(c);
    c = setTimeout(() => confirmIfStable(o.home, Date.now(), o.live), GRACE_MS + 1000);
    c.unref();
  };
  return {
    arm() {
      if (!watched()) return;
      const p = readPending(o.home);
      if (p?.online_at) {
        confirmIfStable(o.home, Date.now(), o.live);
        return;
      }
      if (p?.survived_at) {
        afterProof();
        return;
      }
      t = setTimeout(() => {
        if (markSurvived(o.home, o.version)) afterProof();
      }, survive);
      t.unref();
    },
    onFirstOnline() {
      if (markOnline(o.home, o.version)) afterProof();
    },
    onEngineCrash() {
      if (noteEngineCrash(o.home, o.version)) rollbackNow();
    },
    onCleanStop() {
      markCleanStop(o.home, o.version);
    },
    disarm() {
      clearTimeout(t);
      clearTimeout(c);
    },
  };
}

export const readLastUpdate = (home: string): LastUpdate | undefined =>
  readJson<LastUpdate>(lastFile(home));

export function takeLastUpdate(home: string, o: { online?: boolean } = {}): string | undefined {
  const l = readLastUpdate(home);
  if (!l || typeof l.line !== "string") return undefined;
  if (l.kind === "updated") {
    const p = readPending(home);
    if (p && !p.online_at && !p.survived_at && o.online !== true) return undefined;
  }
  try {
    fs.rmSync(lastFile(home), { force: true });
  } catch {
  }
  return l.line;
}
