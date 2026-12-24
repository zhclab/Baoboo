// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

function modeOf(file: string, fallback: number): number {
  try {
    const st = fs.statSync(file);
    return st.isFile() ? st.mode & 0o777 : fallback;
  } catch {
    return fallback;
  }
}

export function linkTarget(file: string): string {
  let cur = file;
  for (let hops = 0; hops < 40; hops++) {
    let to: string;
    try {
      to = fs.readlinkSync(cur);
    } catch {
      return cur;
    }
    cur = path.resolve(fs.realpathSync(path.dirname(cur)), to);
  }
  throw new Error(
    `${file} is a link that leads back to itself. Fix the link, then run this again.`,
  );
}

export const bomOf = (text: string): string => (text.startsWith("\uFEFF") ? "\uFEFF" : "");
export const withoutBom = (text: string): string => text.slice(bomOf(text).length);

export function replaceFile(file: string, text: string, o: { newMode?: number } = {}): void {
  const mode = modeOf(file, o.newMode ?? 0o600);
  const tmp = `${file}.baoboo-${crypto.randomBytes(8).toString("hex")}.tmp`;
  const fd = fs.openSync(
    tmp,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW,
    mode,
  );
  let placed = false;
  try {
    try {
      fs.fchmodSync(fd, mode);
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
    placed = true;
  } finally {
    if (!placed) fs.rmSync(tmp, { force: true });
  }
}


export interface Update<T> {
  next: string | undefined;
  result: T;
  remove?: true;
}

export class NotUtf8Error extends Error {
  constructor(file: string) {
    super(
      `${file} is not saved as UTF-8 text, so Baoboo left it exactly as it is. Open it in a text editor and remove the Baoboo block by hand.`,
    );
    this.name = "NotUtf8Error";
  }
}
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;
const MAX_TRIES = 8;

let afterAsideForTest: ((file: string, aside: string) => void) | undefined;
export function setAfterAsideForTest(f: ((file: string, aside: string) => void) | undefined): void {
  afterAsideForTest = f;
}
let beforeCommit: ((file: string, attempt: number) => void) | undefined;
export function setBeforeCommitForTest(
  f: ((file: string, attempt: number) => void) | undefined,
): void {
  beforeCommit = f;
}

function readOrAbsent(file: string): string | undefined {
  try {
    const bytes: Buffer | string = fs.readFileSync(file);
    if (typeof bytes === "string") return bytes;
    try {
      return STRICT_UTF8.decode(bytes);
    } catch {
      throw new NotUtf8Error(file);
    }
  } catch (e) {
    if (e instanceof NotUtf8Error) throw e;
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

let beforeTakeover: ((lock: string) => void) | undefined;
export function setBeforeTakeoverForTest(f: ((lock: string) => void) | undefined): void {
  beforeTakeover = f;
}

const lockAge = (lock: string): number => Date.now() - fs.lstatSync(lock).mtimeMs;

function takeLock(file: string): () => void {
  const lock = `${file}.baoboo-lock`;
  const token = `${process.pid}:${crypto.randomBytes(8).toString("hex")}`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(
        lock,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW,
        0o600,
      );
      fs.writeSync(fd, token);
      fs.closeSync(fd);
      return () => {
        try {
          if (fs.readFileSync(lock, "utf8") === token) fs.rmSync(lock, { force: true });
        } catch {
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    try {
      if (lockAge(lock) > LOCK_STALE_MS) {
        beforeTakeover?.(lock);
        const aside = `${lock}.${crypto.randomBytes(8).toString("hex")}.old`;
        fs.renameSync(lock, aside);
        if (lockAge(aside) > LOCK_STALE_MS) {
          fs.rmSync(aside, { force: true });
          continue;
        }
        try {
          fs.linkSync(aside, lock);
        } catch {
        }
        fs.rmSync(aside, { force: true });
      }
    } catch {
    }
    if (Date.now() > until)
      throw new Error(
        `Another Baoboo step is changing ${file} right now, so nothing was written. Try again in a moment.`,
      );
    sleepSync(25);
  }
}

function removeIfUnchanged(file: string, seen: string): boolean {
  const aside = `${file}.baoboo-${crypto.randomBytes(8).toString("hex")}.del`;
  try {
    fs.renameSync(file, aside);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw e;
  }
  let same: boolean;
  try {
    same = readOrAbsent(aside) === seen;
  } catch {
    same = false;
  }
  if (same) {
    fs.rmSync(aside, { force: true });
    return true;
  }
  afterAsideForTest?.(file, aside);
  try {
    fs.linkSync(aside, file);
  } catch {
    try {
      fs.copyFileSync(aside, file, fs.constants.COPYFILE_EXCL);
    } catch {
      throw new Error(
        `Your edited copy of ${file} was kept, nothing of it was deleted. It is now saved as ${aside}. Move it back to ${file} when you are ready.`,
      );
    }
  }
  fs.rmSync(aside, { force: true });
  return false;
}

export function updateFile<T>(
  file: string,
  compute: (current: string | undefined) => Update<T>,
  o: { newMode?: number } = {},
): T {
  const release = takeLock(file);
  try {
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      const seen = readOrAbsent(file);
      const u = compute(seen);
      if (u.remove && seen !== undefined) {
        beforeCommit?.(file, attempt);
        if (removeIfUnchanged(file, seen)) return u.result;
        continue;
      }
      if (u.next === undefined) return u.result;
      const mode = modeOf(file, o.newMode ?? 0o600);
      const tmp = `${file}.baoboo-${crypto.randomBytes(8).toString("hex")}.tmp`;
      const fd = fs.openSync(
        tmp,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW,
        mode,
      );
      let placed = false;
      try {
        try {
          fs.fchmodSync(fd, mode);
          fs.writeFileSync(fd, u.next);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        beforeCommit?.(file, attempt);
        if (readOrAbsent(file) !== seen) continue;
        fs.renameSync(tmp, file);
        placed = true;
        return u.result;
      } finally {
        if (!placed) fs.rmSync(tmp, { force: true });
      }
    }
    throw new Error(
      `${file} kept changing while Baoboo tried to update it, so nothing was written. Close the app that uses it for a moment and try again.`,
    );
  } finally {
    release();
  }
}
