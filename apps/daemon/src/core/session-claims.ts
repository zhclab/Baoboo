// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { dirNow, type DirSource } from "./host-config.js";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { ConfigStore } from "./config.js";
import { LockBusyError, LockUnsupportedError, withFileLock, withFileLockAsync } from "./lock.js";

export const CLAIMS_FILE = "session-claims.json";
export const CLAIMS_LOCK = "session-claims.lock";
export const REQUEST_TTL_MS = 30 * 60_000;
export const RECORD_GRACE_MS = 2 * 60_000;

export interface SessionKey {
  host: string;
  sessionId: string;
}
export interface ClaimEntry {
  ai: string;
  state: "requested" | "confirmed";
  host: string;
  holder_pid?: number;
  at: string;
  expires_at?: string;
}
export interface ClaimsFile {
  v: 1;
  sessions: Record<string, ClaimEntry>;
}

export const claimKey = (k: SessionKey): string =>
  `${k.host.startsWith("claude") ? "claude" : k.host}:${k.sessionId}`;
const sameKey = (a: SessionKey, b: SessionKey) => claimKey(a) === claimKey(b);

const empty = (): ClaimsFile => ({ v: 1, sessions: {} });

export type ClaimRefusal = { ok: false; other: ClaimEntry };

export class ClaimsUnavailable extends Error {
  constructor(why: string, cause?: unknown) {
    super(
      `Baoboo's record of which conversation belongs to which AI can't be used right now (${why})`,
      { cause },
    );
    this.name = "ClaimsUnavailable";
  }
}

export interface LiveRecords {
  ais(): Set<string> | undefined;
  binding(ai: string): SessionKey | null | undefined;
  pending(ai: string): SessionKey | null | undefined;
  gone?(k: SessionKey): boolean;
  hostDirs?(): string[];
}

export function homeRecords(home: string, o: { claudeDir?: DirSource } = {}): LiveRecords {
  const cs = new ConfigStore(home);
  const devOf = (): Map<string, string> | undefined => {
    try {
      return new Map(cs.load().agents.map((a) => [a.actor_id.toLowerCase(), a.device_id]));
    } catch {
      return undefined;
    }
  };
  const hostDirs = new Set<string>();
  const kv = (ai: string, key: string): SessionKey | null | undefined => {
    const devs = devOf();
    if (!devs) return undefined;
    const dev = devs.get(ai);
    if (!dev) return null;
    const file = path.join(cs.paths.agentDir(dev), "store.db");
    if (!fs.existsSync(file)) return null;
    let db: Database.Database | undefined;
    try {
      db = new Database(file, { readonly: true, fileMustExist: true });
      const has = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'")
        .get();
      if (!has) return null;
      const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as
        { value: string } | undefined;
      if (!row) return null;
      const r = JSON.parse(row.value) as {
        host?: string;
        nativeSessionId?: string;
        confirmed?: boolean;
        hostDir?: string;
      };
      if (typeof r.nativeSessionId !== "string" || typeof r.host !== "string") return null;
      if (typeof r.hostDir === "string" && path.isAbsolute(r.hostDir)) hostDirs.add(r.hostDir);
      if (key === "bind.binding" && r.confirmed === false) return null;
      return { host: r.host, sessionId: r.nativeSessionId };
    } catch {
      return undefined;
    } finally {
      db?.close();
    }
  };
  return {
    ais: () => {
      const m = devOf();
      return m ? new Set(m.keys()) : undefined;
    },
    hostDirs: () => {
      for (const ai of devOf()?.keys() ?? []) {
        kv(ai, "bind.binding");
        kv(ai, "bind.pending");
      }
      return [...hostDirs];
    },
    binding: (ai) => kv(ai, "bind.binding"),
    pending: (ai) => kv(ai, "bind.pending"),
    gone: (k) => {
      if (!k.host.startsWith("claude") || o.claudeDir === undefined) return false;
      for (const ai of devOf()?.keys() ?? []) {
        kv(ai, "bind.binding");
        kv(ai, "bind.pending");
      }
      const dirs = [...new Set([dirNow(o.claudeDir), ...hostDirs])];
      for (const dir of dirs) {
        try {
          for (const d of fs.readdirSync(path.join(dir, "projects")))
            if (fs.existsSync(path.join(dir, "projects", d, `${k.sessionId}.jsonl`))) return false;
          for (const n of fs.readdirSync(path.join(dir, "sessions"))) {
            if (!/^\d+\.json$/.test(n)) continue;
            let j: unknown;
            try {
              j = JSON.parse(fs.readFileSync(path.join(dir, "sessions", n), "utf8"));
            } catch {
              return false;
            }
            if (typeof j !== "object" || j === null) return false;
            if ((j as { sessionId?: unknown }).sessionId === k.sessionId) return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    },
  };
}

const heldHere = new Set<string>();
let noClaimsWait = 0;

export class SessionClaims {
  readonly file: string;
  readonly lock: string;
  constructor(
    home: string,
    private readonly records?: LiveRecords,
    private readonly now: () => number = Date.now,
    private readonly lockWaitMs = 250,
  ) {
    this.file = path.join(home, CLAIMS_FILE);
    this.lock = path.join(home, CLAIMS_LOCK);
  }

  read(): ClaimsFile {
    const once = (): ClaimsFile | "bad" => {
      try {
        const j = JSON.parse(fs.readFileSync(this.file, "utf8")) as ClaimsFile;
        return j?.v === 1 && j.sessions && typeof j.sessions === "object" ? j : "bad";
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ENOENT" ? empty() : "bad";
      }
    };
    const a = once();
    if (a !== "bad") return a;
    const b = this.withLock(() => once());
    if (b !== "bad") return b;
    this.change(() => undefined);
    const c = once();
    if (c === "bad") throw new ClaimsUnavailable("its file cannot be read");
    return c;
  }

  live(key: string, e: ClaimEntry): boolean {
    const t = this.now();
    if (e.state === "requested" && e.expires_at && Date.parse(e.expires_at) <= t) return false;
    const r = this.records;
    if (!r) return true;
    const ais = r.ais();
    if (ais && !ais.has(e.ai)) return false;
    const k = this.parse(key);
    const young = t - Date.parse(e.at) < RECORD_GRACE_MS;
    const b = r.binding(e.ai);
    const p = r.pending(e.ai);
    if (b === undefined || p === undefined) return true;
    const names = (b && sameKey(b, k)) || (p && sameKey(p, k));
    if (e.state === "confirmed" && names && r.gone?.(k) && !young) return false;
    if (names) return true;
    return young;
  }

  holder(k: SessionKey, f: ClaimsFile = this.read()): ClaimEntry | undefined {
    const key = claimKey(k);
    const e = f.sessions[key];
    return e && this.live(key, e) ? e : undefined;
  }

  reserve(ai: string, k: SessionKey, holderPid?: number): { ok: true } | ClaimRefusal {
    return this.change((f) => {
      const cur = this.holder(k, f);
      if (cur && cur.ai !== ai) return { ok: false, other: cur };
      for (const [key, e] of Object.entries(f.sessions))
        if (e.ai === ai && e.state === "requested") delete f.sessions[key];
      if (cur?.state === "confirmed") return { ok: true };
      f.sessions[claimKey(k)] = {
        ai,
        state: "requested",
        host: k.host,
        ...(holderPid ? { holder_pid: holderPid } : {}),
        at: new Date(this.now()).toISOString(),
        expires_at: new Date(this.now() + REQUEST_TTL_MS).toISOString(),
      };
      return { ok: true };
    });
  }

  release(ai: string, k: SessionKey): void {
    this.change((f) => {
      const e = f.sessions[claimKey(k)];
      if (e?.ai === ai && e.state === "requested") delete f.sessions[claimKey(k)];
      return undefined;
    });
  }

  confirm(ai: string, k: SessionKey): { ok: true } | ClaimRefusal {
    return this.change((f) => {
      const cur = this.holder(k, f);
      if (cur && cur.ai !== ai) return { ok: false, other: cur };
      for (const [key, e] of Object.entries(f.sessions)) if (e.ai === ai) delete f.sessions[key];
      f.sessions[claimKey(k)] = {
        ai,
        state: "confirmed",
        host: k.host,
        ...(cur?.holder_pid ? { holder_pid: cur.holder_pid } : {}),
        at: new Date(this.now()).toISOString(),
      };
      return { ok: true };
    });
  }

  adopt(ai: string, k: SessionKey, holderPid?: number): { ok: true } | ClaimRefusal {
    return this.change((f) => {
      const cur = this.holder(k, f);
      if (cur?.ai === ai && cur.state === "confirmed") return { ok: true };
      if (cur && cur.ai !== ai && cur.state === "confirmed") return { ok: false, other: cur };
      for (const [key, e] of Object.entries(f.sessions))
        if (e.ai === ai && e.state === "confirmed") delete f.sessions[key];
      f.sessions[claimKey(k)] = {
        ai,
        state: "confirmed",
        host: k.host,
        ...(holderPid ? { holder_pid: holderPid } : {}),
        at: new Date(this.now()).toISOString(),
      };
      return { ok: true };
    });
  }

  setHolder(ai: string, k: SessionKey, pid: number): void {
    this.change((f) => {
      const e = f.sessions[claimKey(k)];
      if (e?.ai === ai && e.holder_pid !== pid) e.holder_pid = pid;
      return undefined;
    });
  }

  drop(ai: string, k: SessionKey): void {
    this.change((f) => {
      const e = f.sessions[claimKey(k)];
      if (e?.ai === ai) delete f.sessions[claimKey(k)];
      return undefined;
    });
  }

  dropAi(ai: string): void {
    this.change((f) => {
      for (const [key, e] of Object.entries(f.sessions)) if (e.ai === ai) delete f.sessions[key];
      return undefined;
    });
  }

  private rebuild(): ClaimsFile | undefined {
    const r = this.records;
    const ais = r?.ais();
    if (!r || !ais) return undefined;
    const f = empty();
    const at = new Date(this.now()).toISOString();
    for (const ai of ais) {
      const b = r.binding(ai);
      const p = r.pending(ai);
      if (b === undefined || p === undefined) return undefined;
      for (const [k, state] of [
        [b, "confirmed"],
        [p, "requested"],
      ] as const) {
        if (!k) continue;
        const key = claimKey(k);
        if (f.sessions[key] && f.sessions[key]!.ai !== ai) return undefined;
        if (f.sessions[key]?.state === "confirmed") continue;
        f.sessions[key] = {
          ai,
          state,
          host: k.host,
          at,
          ...(state === "requested"
            ? { expires_at: new Date(this.now() + REQUEST_TTL_MS).toISOString() }
            : {}),
        };
      }
    }
    return f;
  }

  private parse(key: string): SessionKey {
    const i = key.indexOf(":");
    return { host: key.slice(0, i), sessionId: key.slice(i + 1) };
  }

  private change<T>(fn: (f: ClaimsFile) => T): T {
    return this.withLock(() => {
      let f: ClaimsFile;
      let before: string;
      try {
        f = JSON.parse(fs.readFileSync(this.file, "utf8")) as ClaimsFile;
        if (f?.v !== 1 || !f.sessions) throw new Error("not a claims file");
        before = JSON.stringify(f);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
          f = empty();
          before = JSON.stringify(f);
        } else {
          const rebuilt = this.rebuild();
          if (!rebuilt) throw new ClaimsUnavailable("its file cannot be read", e);
          f = rebuilt;
          before = "";
        }
      }
      const r = fn(f);
      for (const [key, e] of Object.entries(f.sessions))
        if (!this.live(key, e)) delete f.sessions[key];
      if (JSON.stringify(f) !== before) {
        const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        const fd = fs.openSync(tmp, "w", 0o600);
        try {
          fs.writeSync(fd, JSON.stringify(f, null, 2) + "\n");
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        fs.renameSync(tmp, this.file);
      }
      return r;
    });
  }

  withLock<T>(fn: () => T): T {
    if (heldHere.has(this.lock)) return fn();
    try {
      return withFileLock(this.lock, fn, noClaimsWait > 0 ? 0 : this.lockWaitMs);
    } catch (e) {
      if (e instanceof Error && e.name === "LockBusyError")
        throw new ClaimsUnavailable("another Baoboo command is changing it", e);
      if (e instanceof Error && e.name === "LockUnsupportedError")
        throw new ClaimsUnavailable(e.message, e);
      throw e;
    }
  }
  async whenLocked<T>(op: () => T): Promise<T> {
    let ran = false;
    try {
      return await withFileLockAsync(
        this.lock,
        () => {
          ran = true;
          heldHere.add(this.lock);
          try {
            return op();
          } finally {
            heldHere.delete(this.lock);
          }
        },
        this.lockWaitMs,
      );
    } catch (e) {
      if (ran || !(e instanceof LockBusyError || e instanceof LockUnsupportedError)) throw e;
    }
    noClaimsWait++;
    try {
      return op();
    } finally {
      noClaimsWait--;
    }
  }
}

export const claimsFor = (home: string, o: { claudeDir?: DirSource } = {}): SessionClaims =>
  new SessionClaims(home, homeRecords(home, o));
