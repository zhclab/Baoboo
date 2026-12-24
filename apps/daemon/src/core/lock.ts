// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export interface LockInfo {
  pid: number;
  role: string;
  since: string;
  kernel?: true;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readInfo(file: string): LockInfo | undefined {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as LockInfo;
    return Number.isInteger(j?.pid) ? j : undefined;
  } catch {
    return undefined;
  }
}

export type LockUnsupportedWhy = "disk" | "not_writable" | "not_database";

export class LockUnsupportedError extends Error {
  constructor(
    file: string,
    cause?: unknown,
    readonly why: LockUnsupportedWhy = "disk",
  ) {
    super(
      why === "not_writable"
        ? `Baoboo can't use its lock file ${kernelFile(file)}: you can't change it or its folder, so Baoboo can't stop two copies of itself from running at once. It was probably made by another user (for example by running Baoboo with sudo) or restored from a backup. To give it back to you, run this (your computer asks for your password), then start Baoboo again:\n  sudo chown -R "$(whoami)" ${q(path.dirname(file))}`
        : why === "not_database"
          ? `Baoboo's lock file ${kernelFile(file)} is damaged (it is not a file Baoboo made) and Baoboo could not replace it. To stop Baoboo and delete that file, run these, then start Baoboo again (it makes a new one):\n  baoboo run --stop\n  rm -f ${q(kernelFile(file))}`
          : `Baoboo can't lock files in ${path.dirname(file)}: this disk does not support it (a network or FAT volume?). Keep Baoboo's data folder (BAOBOO_HOME) on a local disk.`,
      { cause },
    );
    this.name = "LockUnsupportedError";
  }
}

export class LockBusyError extends Error {
  constructor(file: string) {
    super(`${path.basename(file)} is held by another process`);
    this.name = "LockBusyError";
  }
}

const kernelFile = (file: string): string => `${file}.db`;
const q = (p: string): string =>
  /^[A-Za-z0-9_./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
const HELD = new Set<Database.Database>();

const sqliteCode = (e: unknown): string => (e as { code?: string }).code ?? "";
const NOT_DB = new Set(["SQLITE_NOTADB", "SQLITE_CORRUPT"]);
const READ_ONLY = new Set(["SQLITE_READONLY", "SQLITE_PERM", "SQLITE_AUTH"]);

function assertWritable(file: string): void {
  for (const p of [kernelFile(file), path.dirname(file)]) {
    try {
      fs.accessSync(p, fs.constants.W_OK);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new LockUnsupportedError(file, e, "not_writable");
    }
  }
}

function takeKernelOnce(file: string, busyMs: number): Database.Database | "busy" {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  assertWritable(file);
  let db: Database.Database;
  try {
    db = new Database(kernelFile(file), { timeout: busyMs });
  } catch (e) {
    const code = sqliteCode(e);
    if (NOT_DB.has(code)) throw new LockUnsupportedError(file, e, "not_database");
    if (READ_ONLY.has(code)) throw new LockUnsupportedError(file, e, "not_writable");
    throw new LockUnsupportedError(file, e);
  }
  try {
    db.exec("BEGIN EXCLUSIVE");
    db.exec("CREATE TABLE IF NOT EXISTS baoboo_lock_probe (x INTEGER)");
    HELD.add(db);
    return db;
  } catch (e) {
    try {
      if (db.inTransaction) db.exec("ROLLBACK");
    } catch {
    }
    db.close();
    const code = sqliteCode(e);
    if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") return "busy";
    if (NOT_DB.has(code)) throw new LockUnsupportedError(file, e, "not_database");
    if (READ_ONLY.has(code)) throw new LockUnsupportedError(file, e, "not_writable");
    throw new LockUnsupportedError(file, e);
  }
}

function takeKernel(file: string, busyMs: number): Database.Database | "busy" {
  try {
    return takeKernelOnce(file, busyMs);
  } catch (e) {
    if (!(e instanceof LockUnsupportedError) || e.why !== "not_database") throw e;
  }
  const guard = `${file}.recover`;
  const g = takeKernelOnce(guard, busyMs === 0 ? 0 : Math.max(busyMs, 1000));
  if (g === "busy") {
    if (busyMs === 0) return "busy";
    throw new LockUnsupportedError(file, undefined, "not_database");
  }
  try {
    try {
      return takeKernelOnce(file, busyMs);
    } catch (e) {
      if (!(e instanceof LockUnsupportedError) || e.why !== "not_database") throw e;
    }
    const aside = `${kernelFile(file)}.damaged-${Date.now()}`;
    try {
      fs.renameSync(kernelFile(file), aside);
    } catch (e) {
      throw new LockUnsupportedError(file, e, "not_database");
    }
    for (const j of ["-journal", "-wal", "-shm"]) fs.rmSync(kernelFile(file) + j, { force: true });
    return takeKernelOnce(file, busyMs);
  } finally {
    dropKernel(g);
  }
}
function dropKernel(db: Database.Database): void {
  HELD.delete(db);
  try {
    db.exec("ROLLBACK");
  } catch {
  }
  db.close();
}

function lookKernel(file: string, readonly = false): "held" | "free" | "unknown" {
  let db: Database.Database;
  try {
    db = new Database(kernelFile(file), {
      timeout: 0,
      fileMustExist: true,
      ...(readonly ? { readonly: true } : {}),
    });
  } catch (e) {
    if (!readonly) return "unknown";
    const code = sqliteCode(e);
    return code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" ? "held" : "unknown";
  }
  try {
    db.prepare("SELECT count(*) FROM sqlite_master").get();
    return "free";
  } catch (e) {
    const code = sqliteCode(e);
    return code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" ? "held" : "unknown";
  } finally {
    db.close();
  }
}
const TAKE_PAST_LOOKS_MS = 1000;

export function observeLock(file: string): "free" | "held" | "unknown" {
  try {
    fs.statSync(kernelFile(file));
    const kernel = lookKernel(file, true);
    if (kernel !== "free") return kernel;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return "unknown";
  }
  const info = readInfo(file);
  if (info) {
    if (info.kernel === true) return "free";
    return info.pid > 0 && !alive(info.pid) ? "free" : "unknown";
  }
  try {
    fs.statSync(file);
    return "unknown";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "free" : "unknown";
  }
}

export function readLock(file: string): LockInfo | undefined {
  const info = readInfo(file);
  if (info && !info.kernel) return alive(info.pid) ? info : undefined;
  if (info && !alive(info.pid)) return undefined;
  if (!info && !fs.existsSync(kernelFile(file))) return undefined;
  const k = lookKernel(file);
  if (k === "unknown") return info;
  return k === "held" ? (info ?? UNKNOWN_HOLDER) : undefined;
}

export const UNKNOWN_HOLDER: LockInfo = Object.freeze({
  pid: 0,
  role: "unknown",
  since: "",
  kernel: true,
}) as LockInfo;

const oldStyleHolder = (file: string): boolean => {
  const i = readInfo(file);
  return !!i && !i.kernel && i.pid !== process.pid && alive(i.pid);
};

export interface AcquireOptions {
  onLost?: () => void;
  watchMs?: number;
}

export function acquireLock(
  file: string,
  role: string,
  o: AcquireOptions = {},
): (() => void) | undefined {
  if (oldStyleHolder(file)) return undefined;
  if (lookKernel(file) === "held") return undefined;
  const until = Date.now() + TAKE_PAST_LOOKS_MS;
  let k = takeKernel(file, 100);
  while (k === "busy") {
    if (Date.now() >= until || lookKernel(file) !== "free") return undefined;
    k = takeKernel(file, 100);
  }
  return holdTaken(file, role, o, k);
}

export async function acquireLockAsync(
  file: string,
  role: string,
  o: AcquireOptions = {},
): Promise<(() => void) | undefined> {
  if (oldStyleHolder(file)) return undefined;
  if (lookKernel(file) === "held") return undefined;
  const until = Date.now() + TAKE_PAST_LOOKS_MS;
  let k = takeKernel(file, 0);
  for (let pause = 5; k === "busy"; pause = Math.min(pause * 2, 50)) {
    if (Date.now() >= until || lookKernel(file) !== "free") return undefined;
    await new Promise((r) => setTimeout(r, pause));
    if (lookKernel(file) === "held") return undefined;
    k = takeKernel(file, 0);
  }
  return holdTaken(file, role, o, k);
}

function holdTaken(
  file: string,
  role: string,
  o: AcquireOptions,
  k: Database.Database,
): (() => void) | undefined {
  if (oldStyleHolder(file)) {
    dropKernel(k);
    return undefined;
  }
  const mine: LockInfo = {
    pid: process.pid,
    role,
    since: new Date().toISOString(),
    kernel: true,
  };
  const text = JSON.stringify(mine);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
  } catch (e) {
    dropKernel(k);
    throw new LockUnsupportedError(file, e, "not_writable");
  }
  try {
    for (let i = 0; ; i++) {
      try {
        fs.linkSync(tmp, file);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "EEXIST") {
          dropKernel(k);
          if (code === "ENOTSUP" || code === "EPERM" || code === "EOPNOTSUPP" || code === "EXDEV")
            throw new LockUnsupportedError(file, e);
          if (code === "EACCES" || code === "EROFS")
            throw new LockUnsupportedError(file, e, "not_writable");
          throw e;
        }
      }
      let ino: number | undefined;
      try {
        ino = fs.statSync(file).ino;
      } catch {
      }
      if (oldStyleHolder(file) || i >= 4) {
        dropKernel(k);
        return undefined;
      }
      try {
        if (ino !== undefined && fs.statSync(file).ino === ino) fs.unlinkSync(file);
      } catch {
      }
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  let held = true;
  const watch = setInterval(() => {
    if (!held || !oldStyleHolder(file)) return;
    held = false;
    clearInterval(watch);
    dropKernel(k);
    o.onLost?.();
  }, o.watchMs ?? 2000);
  watch.unref();
  return () => {
    clearInterval(watch);
    if (!held) return;
    held = false;
    try {
      if (fs.readFileSync(file, "utf8") === text) fs.unlinkSync(file);
    } catch {
    }
    dropKernel(k);
  };
}

export function withFileLock<T>(file: string, fn: () => T, waitMs = 250): T {
  const k = takeKernel(file, waitMs);
  if (k === "busy") throw new LockBusyError(file);
  return runHeld(file, k, fn);
}

export async function withFileLockAsync<T>(file: string, fn: () => T, waitMs = 250): Promise<T> {
  const until = Date.now() + waitMs;
  for (let pause = 5; ; pause = Math.min(pause * 2, 50)) {
    const k = takeKernel(file, 0);
    if (k !== "busy") return runHeld(file, k, fn);
    if (Date.now() >= until) throw new LockBusyError(file);
    await new Promise((r) => setTimeout(r, pause));
  }
}

function runHeld<T>(file: string, k: Database.Database, fn: () => T): T {
  let r: T;
  try {
    r = fn();
  } finally {
    dropKernel(k);
  }
  if (r !== null && typeof (r as { then?: unknown } | undefined)?.then === "function") {
    (r as PromiseLike<unknown>).then(undefined, () => undefined);
    throw new TypeError(
      `withFileLock(${path.basename(file)}): the function returned a promise; the lock covers synchronous work only`,
    );
  }
  return r;
}

export function tryKernelLock(
  file: string,
  options: { recoverCorrupt?: boolean } = {},
): (() => void) | "busy" {
  const k = options.recoverCorrupt === false ? takeKernelOnce(file, 0) : takeKernel(file, 0);
  if (k === "busy") return "busy";
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    dropKernel(k);
  };
}

export function holderLabel(role: string | undefined, pid: number | undefined): string {
  const who =
    role === "desktop"
      ? "the Baoboo desktop app"
      : role === "engine" || role === "supervisor"
        ? "the Baoboo background program"
        : role === "unknown"
          ? "another Baoboo program"
          : role === "run" || role === undefined
            ? "`baoboo run`"
            : `\`baoboo ${role}\``;
  return pid ? `${who} (process ${pid})` : who;
}

export function anyRunning(home: string): boolean {
  try {
    const dir = path.join(home, "agents");
    return fs
      .readdirSync(dir)
      .some((d) => readLock(path.join(dir, d, "engine.lock")) !== undefined);
  } catch {
    return false;
  }
}

export function holdersIn(home: string): string[] {
  const held: string[] = [];
  const look = (file: string): void => {
    const l = readLock(file);
    if (l) held.push(holderLabel(l.role, l.pid));
  };
  look(path.join(home, "runner.lock"));
  const dir = path.join(home, "agents");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      held.push("a folder Baoboo could not look into");
  }
  for (const n of names.sort())
    for (const f of ["engine.lock", "channel.lock"]) look(path.join(dir, n, f));
  return held;
}
