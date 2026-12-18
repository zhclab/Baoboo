// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { tryKernelLock } from "../core/lock.js";

export const TURN_STALE_MS = 90_000;
export const TURN_BEAT_MS = 20_000;
const POLL_MS = 250;
const HOLDER = ".window-holder";

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | null)?.code ?? "";
const lockCode = (e: unknown): string => codeOf((e as Error | null)?.cause) || codeOf(e);
const isContention = (e: unknown): boolean => /^SQLITE_(?:BUSY|LOCKED)(?:_|$)/.test(lockCode(e));
const isIoFailure = (e: unknown): boolean =>
  /^(?:EACCES|EPERM|ENOSPC|EDQUOT|EROFS|EIO|ENOTDIR|SQLITE_(?:CANTOPEN|READONLY|IOERR|FULL|PERM)(?:_\w+)?)$/.test(
    lockCode(e),
  );

export interface Turn {
  release(): void;
}

export function holdThroughChildClose(
  child: {
    pid?: number | undefined;
    on(event: "close" | "error", cb: () => void): void;
    once?(event: "exit", cb: () => void): void;
  },
  release: () => void,
  onClose?: () => void,
  onError?: () => void,
): void {
  let released = false;
  const done = () => {
    if (released) return;
    released = true;
    release();
  };
  child.once?.("exit", done);
  child.on("close", () => {
    done();
    onClose?.();
  });
  child.on("error", () => {
    if (child.pid === undefined) done();
    onError?.();
  });
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

interface Ticket {
  name: string;
  at: number;
  pid: number;
}

function readTickets(
  dir: string,
  seen: Map<string, { beat: number; since: number }>,
  clock: () => number,
): Ticket[] {
  const out: Ticket[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return out;
    throw e;
  }
  for (const name of names) {
    const m = /^(\d{15})-(\d+)-[0-9a-f]+$/.exec(name);
    if (!m) continue;
    const at = Number(m[1]);
    const pid = Number(m[2]);
    let beat: number;
    try {
      beat = fs.statSync(path.join(dir, name)).mtimeMs;
    } catch {
      continue;
    }
    const mono = clock();
    const was = seen.get(name);
    if (!was || was.beat !== beat) seen.set(name, { beat, since: mono });
    const idle = mono - (seen.get(name)?.since ?? mono);
    if (idle > TURN_STALE_MS || !pidAlive(pid)) {
      try {
        fs.rmSync(path.join(dir, name), { force: true });
      } catch {
      }
      continue;
    }
    out.push({ name, at, pid });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function acquireTurn(
  dir: string,
  signal?: AbortSignal,
  o: { pollMs?: number; now?: () => number; beatMs?: number; mono?: () => number } = {},
): Promise<Turn | undefined> {
  const now = o.now ?? Date.now;
  if (signal?.aborted) return undefined;
  const name = `${String(now()).padStart(15, "0")}-${process.pid}-${crypto.randomBytes(12).toString("hex")}`;
  const file = path.join(dir, name);
  try {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    }
  } catch (e) {
    if (isIoFailure(e)) return { release: () => undefined };
    throw e;
  }
  const seen = new Map<string, { beat: number; since: number }>();
  let released = false;
  let dropHolder: (() => void) | undefined;
  const beat = setInterval(() => {
    try {
      const t = new Date();
      fs.utimesSync(file, t, t);
    } catch {
    }
  }, o.beatMs ?? TURN_BEAT_MS);
  beat.unref?.();
  const release = (): void => {
    if (released) return;
    released = true;
    clearInterval(beat);
    try {
      fs.rmSync(file, { force: true });
    } catch {
    } finally {
      dropHolder?.();
    }
  };
  for (;;) {
    if (signal?.aborted) {
      release();
      return undefined;
    }
    try {
      const first = readTickets(dir, seen, o.mono ?? (() => performance.now()))[0];
      if (!first || first.name === name) {
        const taken = tryKernelLock(path.join(dir, HOLDER), { recoverCorrupt: false });
        if (taken !== "busy") {
          dropHolder = taken;
          if (signal?.aborted) {
            release();
            return undefined;
          }
          return { release };
        }
      }
    } catch (e) {
      if (!isContention(e)) {
        release();
        if (isIoFailure(e)) return { release: () => undefined };
        throw e;
      }
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(done, o.pollMs ?? POLL_MS);
      const onAbort = (): void => done();
      function done(): void {
        clearTimeout(t);
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    if (signal?.aborted) {
      release();
      return undefined;
    }
  }
}
