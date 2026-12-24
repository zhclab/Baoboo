// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ApiError, localError } from "../api/errors.js";
import type { Logger } from "../core/logger.js";
import type { ReceivedFileRow, ReceivedFileState, Store } from "../core/store.js";
import { writeAllSync } from "../core/write-all.js";
import { FileExists, type PublishIntent, type SaveRecord } from "../core/path-identity.js";
import { LOW_DISK_SENTENCE, sha256File } from "./files.js";
import { DISK_FLOOR_BYTES, freeBytes } from "../tasks/sandbox-guard.js";

const GIB = 1024 ** 3;

export const RECEIVED_ROOM: {
  perFolderBytes: number;
  perAiBytes: number;
  floorBytes: number;
  freeBytes: (dir: string) => number | undefined;
} = {
  perFolderBytes: 2 * GIB,
  perAiBytes: 8 * GIB,
  floorBytes: DISK_FLOOR_BYTES,
  freeBytes: (dir) => {
    try {
      return freeBytes(dir);
    } catch {
      return undefined;
    }
  },
};

export const MAX_NUMBERED_COPIES = 99;

const size = (n: number) =>
  n >= GIB / 10
    ? `${Math.round((n / GIB) * 10) / 10} GB`
    : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;

export const ROOM_SENTENCES = {
  lowDisk: () => LOW_DISK_SENTENCE,
  folderFull: (used: number, cap: number) =>
    `Not saved: this folder holds ${size(used)} of ${size(cap)} already. Tell the sender; the owner can tidy it.`,
  aiFull: (used: number, cap: number) =>
    `Not saved: files this AI saved hold ${size(used)} of ${size(cap)} on this computer. Tell the sender; the owner can tidy its downloads folders.`,
  tooManyCopies: () =>
    `Not saved: ${MAX_NUMBERED_COPIES} copies of this file name are already in that folder. Tell the sender; the owner can clear old copies.`,
};

export const RECALLED_WHILE_SAVING =
  "Not saved: the sender took this file back while it was downloading.";

export const isStagingName = (p: string): boolean =>
  path.basename(p).startsWith(".baoboo-download-");

function presentLinks(all: readonly ReceivedFileRow[], r: ReceivedFileRow): bigint {
  if (r.dev === null || r.ino === null) return 0n;
  let n = 0n;
  for (const o of all) {
    if (o.path === r.path || o.dev !== r.dev || o.ino !== r.ino) continue;
    try {
      const st = fs.lstatSync(o.path, { bigint: true });
      if (st.isFile() && String(st.dev) === r.dev && String(st.ino) === r.ino) n++;
    } catch {
    }
  }
  return n;
}

const isGone = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

function stillThere(r: ReceivedFileRow): number | "forget" {
  try {
    const st = fs.lstatSync(r.path, { bigint: true });
    if (!st.isFile()) return "forget";
    if (r.ino !== null && String(st.ino) !== r.ino) return "forget";
    return Number(st.size);
  } catch (e) {
    return isGone(e) ? "forget" : r.size_bytes;
  }
}

export function receivedRoomRefusal(
  store: Store,
  folder: string,
  incoming: number,
  peak: number = incoming,
): Error | undefined {
  const room = RECEIVED_ROOM;
  const free = room.freeBytes(fs.existsSync(folder) ? folder : path.dirname(folder));
  if (free === undefined || free - peak < room.floorBytes)
    return localError("payload_too_large", ROOM_SENTENCES.lowDisk());
  const here = path.resolve(folder);
  let mine = 0;
  let inFolder = 0;
  const rows: { r: ReceivedFileRow; n: number }[] = [];
  const named = new Set<string>();
  for (const r of store.receivedFiles()) {
    if (r.owner) continue;
    if ((r.state ?? "saved") !== "saved") {
      rows.push({ r, n: r.size_bytes });
      continue;
    }
    const n = stillThere(r);
    if (n === "forget") {
      store.dropReceivedFile(r.path);
      continue;
    }
    rows.push({ r, n });
    if (!isStagingName(r.path) && r.dev !== null && r.ino !== null) named.add(`${r.dev}:${r.ino}`);
  }
  for (const { r, n } of rows) {
    if (isStagingName(r.path) && r.dev !== null && r.ino !== null && named.has(`${r.dev}:${r.ino}`))
      continue;
    mine += n;
    if (path.dirname(r.path) === here) inFolder += n;
  }
  if (inFolder + incoming > room.perFolderBytes)
    return localError(
      "payload_too_large",
      ROOM_SENTENCES.folderFull(inFolder, room.perFolderBytes),
    );
  if (mine + incoming > room.perAiBytes)
    return localError("payload_too_large", ROOM_SENTENCES.aiFull(mine, room.perAiBytes));
  return undefined;
}

export function sameVolume(a: string, b: string): boolean {
  const dev = (p: string): bigint | undefined => {
    for (let cur = path.resolve(p); ; cur = path.dirname(cur)) {
      try {
        return fs.statSync(cur, { bigint: true }).dev;
      } catch {
        if (path.dirname(cur) === cur) return undefined;
      }
    }
  };
  const x = dev(a);
  return x !== undefined && x === dev(b);
}

const HASH_RECHECK_BYTES = 32 * 1024 * 1024;

export async function findRecordedCopy(
  store: Store,
  fileId: string,
  dir: string,
  want: { sizeBytes?: number; sha256?: string; messageId?: string },
): Promise<ReceivedFileRow | undefined> {
  const here = path.resolve(dir);
  const recalled = new Set(store.recalledReceivedFiles().map((r) => r.path));
  const all = store.receivedFiles();
  for (const r of all) {
    if (r.file_id !== fileId || path.dirname(r.path) !== here || recalled.has(r.path)) continue;
    if (isStagingName(r.path)) continue;
    if (r.owner || (r.state ?? "saved") !== "saved") continue;
    if (want.sizeBytes !== undefined && want.sizeBytes !== r.size_bytes) continue;
    if (want.sha256 !== undefined && want.sha256.toLowerCase() !== r.sha256) continue;
    if (r.dev === null || r.ino === null) continue;
    try {
      const st = fs.lstatSync(r.path, { bigint: true });
      if (!st.isFile() || st.nlink > 1n + presentLinks(all, r)) continue;
      if (String(st.dev) !== r.dev || String(st.ino) !== r.ino) continue;
      if (Number(st.size) !== r.size_bytes) continue;
      if (Math.floor(Number(st.mtimeMs)) > Date.parse(r.created_at)) continue;
      if (r.size_bytes <= HASH_RECHECK_BYTES && (await sha256File(r.path)) !== r.sha256) continue;
      return r;
    } catch (e) {
      if (isGone(e)) continue;
      throw e;
    }
  }
  return undefined;
}

export function recordReceivedFile(
  store: Store,
  r: Omit<ReceivedFileRow, "created_at" | "dev" | "ino">,
): void {
  let dev: string | null = null;
  let ino: string | null = null;
  try {
    const st = fs.lstatSync(r.path, { bigint: true });
    dev = String(st.dev);
    ino = String(st.ino);
  } catch {
  }
  try {
    store.addReceivedFile({ ...r, dev, ino });
  } catch {
  }
}

export function recordStagingLeftover(
  store: Store,
  saved: { path: string; size: number; sha256: string; stagingLeftover?: string },
  fileId: string,
  known: { messageId?: string | null; conversationId?: string | null } | undefined,
): void {
  if (!saved.stagingLeftover) return;
  try {
    const a = fs.lstatSync(saved.path, { bigint: true });
    const b = fs.lstatSync(saved.stagingLeftover, { bigint: true });
    if (!b.isFile() || a.dev !== b.dev || a.ino !== b.ino) return;
  } catch {
    return;
  }
  recordReceivedFile(store, {
    path: saved.stagingLeftover,
    file_id: fileId,
    message_id: known?.messageId ?? null,
    conversation_id: known?.conversationId ?? null,
    size_bytes: saved.size,
    sha256: saved.sha256,
  });
}


type Row = Omit<ReceivedFileRow, "created_at">;
const asRow = (r: ReceivedFileRow): Row => {
  const out: Partial<ReceivedFileRow> = { ...r };
  delete out.created_at;
  return out as Row;
};
type Ident = { dev: string; ino: string };

const stateOf = (r: ReceivedFileRow): ReceivedFileState => r.state ?? "saved";
const unverified = (r: ReceivedFileRow): boolean =>
  stateOf(r) === "writing" || stateOf(r) === "creating";

export const NOT_RECORDED =
  "Not saved: Baoboo could not keep a record of this file just now, so nothing was saved. Try again.";

export const SPLIT_FAILED =
  "Not saved yet: Baoboo could not finish tidying a private copy in that folder. Try again; if it keeps happening, check that this folder can be written and has free space.";

export const LEASE_UNAVAILABLE =
  "Not saved: Baoboo could not make sure no other save of this file is running just now, so nothing was saved. Try again.";

export const LEFT_WHILE_SAVING =
  "Not saved: this AI is no longer in the chat this file came from, so the file was not saved.";

export const REUSE_UNKNOWN =
  "Not saved: Baoboo could not check the copy already saved in that folder just now. Try again.";

export const CHANGED_WHILE_SAVING =
  "Not saved: the file changed while it was being saved. Try again.";

export const CHAT_UNKNOWN =
  "Not saved: Baoboo could not check just now that this AI can still see the chat this file came from. Try again in a moment.";

export const EARLIER_TRY_UNFINISHED =
  "Not saved yet: an earlier try to save this file in that folder could not be finished. Try again in a moment; if it keeps happening, move the file with this name out of that folder and try again.";

export const RECALL_UNCHECKED =
  "Not handed out: Baoboo could not check just now whether the sender has taken this file back. Try again in a moment.";

function lstatFile(p: string): fs.BigIntStats | undefined {
  try {
    const st = fs.lstatSync(p, { bigint: true });
    return st.isFile() ? st : undefined;
  } catch {
    return undefined;
  }
}

const identOf = (st: fs.BigIntStats): Ident => ({ dev: String(st.dev), ino: String(st.ino) });
const sameId = (r: { dev: string | null; ino: string | null }, id: Ident) =>
  r.dev === id.dev && r.ino === id.ino;

function unlinkAliasIf(alias: string, want: Ident): boolean {
  try {
    const st = fs.lstatSync(alias, { bigint: true });
    if (!st.isFile() || String(st.dev) !== want.dev || String(st.ino) !== want.ino) return false;
    fs.unlinkSync(alias);
    return true;
  } catch (e) {
    return isGone(e);
  }
}

function hashFd(fd: number, out?: number): { size: number; sha256: string } {
  const h = createHash("sha256");
  const buf = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  for (;;) {
    const n = fs.readSync(fd, buf, 0, buf.length, null);
    if (n === 0) break;
    h.update(buf.subarray(0, n));
    if (out !== undefined) {
      writeAllSync(out, buf, 0, n);
    }
    size += n;
  }
  return { size, sha256: h.digest("hex") };
}

function splitOff(
  visible: string,
  want: Ident & { size: number; sha256: string },
  tmp: string,
  created: (id: Ident) => void,
): Ident | undefined {
  let src: number | undefined;
  let out: number | undefined;
  let made = false;
  try {
    src = fs.openSync(visible, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(src, { bigint: true });
    if (!st.isFile() || String(st.dev) !== want.dev || String(st.ino) !== want.ino)
      return undefined;
    if (Number(st.size) !== want.size) return undefined;
    const W =
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
    out = fs.openSync(tmp, W, 0o600);
    made = true;
    const o0 = fs.fstatSync(out, { bigint: true });
    created(identOf(o0));
    const copied = hashFd(src, out);
    if (copied.size !== want.size || copied.sha256 !== want.sha256) return undefined;
    fs.fchmodSync(out, Number(st.mode & 0o777n));
    fs.futimesSync(out, Number(st.atimeMs) / 1000, Number(st.mtimeMs) / 1000);
    fs.fsyncSync(out);
    const o = fs.fstatSync(out, { bigint: true });
    if (o.nlink !== 1n) return undefined;
    const again = lstatFile(visible);
    if (!again || String(again.dev) !== want.dev || String(again.ino) !== want.ino)
      return undefined;
    fs.renameSync(tmp, visible);
    made = false;
    return identOf(o);
  } catch {
    return undefined;
  } finally {
    if (made)
      try {
        fs.unlinkSync(tmp);
      } catch {
        try {
          if (out !== undefined) fs.ftruncateSync(out, 0);
        } catch {
        }
      }
    for (const fd of [src, out])
      if (fd !== undefined)
        try {
          fs.closeSync(fd);
        } catch {
        }
  }
}

function resolveUnknown(r: ReceivedFileRow, all: readonly ReceivedFileRow[]): Ident | undefined {
  const st = lstatFile(r.path);
  if (!st) return undefined;
  const id = identOf(st);
  if (all.some((o) => o.path !== r.path && o.file_id === r.file_id && sameId(o, id))) return id;
  if (st.nlink !== 1n || Number(st.size) !== r.size_bytes) return undefined;
  let fd: number | undefined;
  try {
    fd = fs.openSync(r.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const f = fs.fstatSync(fd, { bigint: true });
    if (f.dev !== st.dev || f.ino !== st.ino) return undefined;
    return hashFd(fd).sha256 === r.sha256 ? id : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function removeSplitCopy(r: ReceivedFileRow): Removal {
  let st: fs.BigIntStats;
  try {
    st = fs.lstatSync(r.path, { bigint: true });
  } catch (e) {
    return isGone(e) ? "gone" : "retry";
  }
  if (!st.isFile() || r.dev === null || r.ino === null || !sameId(r, identOf(st))) return "kept";
  try {
    fs.unlinkSync(r.path);
  } catch (e) {
    return isGone(e) ? "gone" : "retry";
  }
  return "removed";
}

function removeWritingCopy(r: ReceivedFileRow): Removal {
  let st: fs.BigIntStats;
  try {
    st = fs.lstatSync(r.path, { bigint: true });
  } catch (e) {
    return isGone(e) ? "gone" : "retry";
  }
  if (!st.isFile()) return "kept";
  if (r.dev === null || r.ino === null) {
    if (st.nlink !== 1n || st.size !== 0n) return "unresolved";
  } else if (!sameId(r, identOf(st))) return "kept";
  try {
    fs.unlinkSync(r.path);
  } catch (e) {
    return isGone(e) ? "gone" : "retry";
  }
  return "removed";
}

function bytesOf(p: string, id: Ident): { size: number; sha256: string } | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const f = fs.fstatSync(fd, { bigint: true });
    if (!f.isFile() || !sameId(id, identOf(f))) return undefined;
    return hashFd(fd);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined)
      try {
        fs.closeSync(fd);
      } catch {
      }
  }
}

function retireLeftovers(
  store: Store,
  rows: readonly ReceivedFileRow[],
  log: Logger | undefined,
): void {
  let all: ReceivedFileRow[];
  try {
    all = store.receivedFiles();
  } catch {
    return;
  }
  let unresolved = 0;
  for (const r of rows) {
    if (!isStagingName(r.path)) continue;
    let how: Removal;
    try {
      how =
        stateOf(r) === "split"
          ? removeSplitCopy(r)
          : unverified(r)
            ? removeWritingCopy(r)
            : removeIfUnchanged(r, all, store);
    } catch (e) {
      how = isGone(e) ? "gone" : "retry";
    }
    if (how === "unresolved") unresolved++;
    if (how === "retry" || how === "unresolved") continue;
    if (
      stateOf(r) === "split" &&
      how === "gone" &&
      all.some(
        (v) =>
          v.file_id === r.file_id &&
          stateOf(v) === "publishing" &&
          !isStagingName(v.path) &&
          path.dirname(v.path) === path.dirname(r.path),
      )
    )
      continue;
    try {
      store.dropReceivedFile(r.path);
    } catch {
    }
  }
  if (unresolved > 0)
    log?.warn(
      "a private download name could not be identified; it stays on record and is checked again later",
      { unresolved },
    );
}

function inOwnFolder(p: string): boolean | undefined {
  try {
    return fs.realpathSync(path.dirname(p)) === path.dirname(p);
  } catch {
    return undefined;
  }
}

function finishCreated(store: Store, r: ReceivedFileRow, log: Logger | undefined): void {
  log?.warn(
    "an earlier save stopped before Baoboo knew which file is its own; the file at that name is kept, and the next save uses a new name",
    { state: "unresolved-foreign" },
  );
  try {
    store.dropReceivedFile(r.path);
  } catch {
  }
}

function finishVisible(
  store: Store,
  r: ReceivedFileRow,
  all: readonly ReceivedFileRow[],
  log: Logger | undefined,
  left: boolean,
): void {
  const drop = (paths: string[]) => {
    try {
      store.changeReceivedFiles([], paths);
    } catch {
    }
  };
  let st: fs.BigIntStats;
  try {
    st = fs.lstatSync(r.path, { bigint: true });
  } catch (e) {
    if (isGone(e)) drop([r.path]);
    return;
  }
  if (st.isFile() && stateOf(r) === "creating" && (r.dev === null || r.ino === null))
    return finishCreated(store, r, log);
  if (!st.isFile() || r.dev === null || r.ino === null) return drop([r.path]);
  const id = identOf(st);
  const t = sameId(r, id)
    ? undefined
    : all.find(
        (o) =>
          stateOf(o) === "split" &&
          o.file_id === r.file_id &&
          path.dirname(o.path) === path.dirname(r.path) &&
          sameId(o, id),
      );
  if (!sameId(r, id) && !t) return drop([r.path]);
  const got = bytesOf(r.path, id);
  if (!got) return;
  const match = got.size === r.size_bytes && got.sha256 === r.sha256;
  if (left && match) {
    if (!inOwnFolder(r.path) || !unlinkAliasIf(r.path, id)) return;
    for (const a of all)
      if (a.file_id === r.file_id && isStagingName(a.path) && sameId(a, id))
        unlinkAliasIf(a.path, id);
    return drop([r.path]);
  }
  if (!match) {
    if (unverified(r) && !t)
      log?.warn(
        "an earlier save stopped part way; the file at that name may have been changed since, so it is kept, and the next save uses a new name",
        { state: "kept-unproven" },
      );
    return drop([r.path]);
  }
  const gone = t ? [t.path] : [];
  const c: SavedCopy = { path: r.path, size: r.size_bytes, sha256: r.sha256 };
  const ctx: Ctx = {
    store,
    log,
    fileId: r.file_id,
    known: { messageId: r.message_id, conversationId: r.conversation_id },
    recordCopy: !r.owner,
  };
  if (st.nlink > 1n) {
    for (const a of all)
      if (
        a.file_id === r.file_id &&
        isStagingName(a.path) &&
        stateOf(a) !== "split" &&
        sameId(a, id)
      )
        unlinkAliasIf(a.path, id);
    const now = lstatFile(r.path);
    if (!now || !sameId(r, identOf(now)) || now.size !== st.size) return;
    if (now.nlink > 1n && onlyRecordedAliasLinks(store, now)) {
      try {
        split(ctx, c, id, stateOf(r) === "publishing");
      } catch {
        return;
      }
      if (gone.length > 0) drop(gone);
      return;
    }
  }
  try {
    if (r.owner) store.changeReceivedFiles([], [...gone, r.path]);
    else store.changeReceivedFiles([{ ...asRow(r), ...id, state: "saved" }], gone);
  } catch {
  }
}

function inFlight(store: Store, fileId: string): boolean {
  if (LOCAL.has(fileId)) return true;
  try {
    const cur = store.getKv(LEASE_PREFIX + fileId);
    return cur !== undefined && !leaseIsStale(cur);
  } catch {
    return true;
  }
}

export function reconcileSaves(
  store: Store,
  log: Logger | undefined,
  only?: { fileId: string; folder: string },
  leftovers = true,
): void {
  const busy = new Map<string, boolean>();
  const here = only && path.resolve(only.folder);
  const ours = (r: ReceivedFileRow) => {
    if (only) return r.file_id === only.fileId && path.dirname(r.path) === here;
    let b = busy.get(r.file_id);
    if (b === undefined) busy.set(r.file_id, (b = inFlight(store, r.file_id)));
    return !b;
  };
  let all: ReceivedFileRow[];
  try {
    all = store.receivedFiles();
  } catch (e) {
    log?.warn("could not read the saved files on record; they are checked again later", {
      error: String(e),
    });
    return;
  }
  const leftNow = new Map<string, boolean | undefined>();
  const covered = (r: ReceivedFileRow): boolean | undefined => {
    if (r.owner || !r.conversation_id) return false;
    if (!leftNow.has(r.conversation_id))
      try {
        leftNow.set(r.conversation_id, store.chatLeft(r.conversation_id));
      } catch {
        leftNow.set(r.conversation_id, undefined);
      }
    return leftNow.get(r.conversation_id);
  };
  for (const r of all)
    if ((stateOf(r) === "publishing" || unverified(r)) && !isStagingName(r.path) && ours(r)) {
      const left = covered(r);
      if (left !== undefined) finishVisible(store, r, all, log, left);
    }
  try {
    all = store.receivedFiles();
  } catch {
    return;
  }
  retireLeftovers(
    store,
    all.filter((r) => isStagingName(r.path) && (leftovers || stateOf(r) !== "saved") && ours(r)),
    log,
  );
}

export function settleAllLeftovers(store: Store, log: Logger): void {
  settleLeftChats(store, log);
  reconcileSaves(store, log);
}

export function settleLeftChats(store: Store, log: Logger | undefined): void {
  let chats: string[];
  try {
    chats = store.leftChats();
  } catch (e) {
    log?.warn("could not read the chats this AI left; they are checked again at the next start", {
      error: String(e),
    });
    return;
  }
  for (const c of chats)
    try {
      if (store.chatLeft(c)) removeCopiesOfChat(store, log, c);
      else store.clearChatLeft(c);
    } catch {
    }
}

const LEASE_PREFIX = "received-save:";
export const RECEIVED_LEASE = { pollMs: 50, staleMs: 30 * 60_000 };
const LOCAL = new Map<string, Promise<void>>();

function leaseIsStale(value: string): boolean {
  const [pidS, atS] = value.split(" ");
  const pid = Number(pidS);
  const at = Number(atS);
  if (!Number.isFinite(at) || Date.now() - at > RECEIVED_LEASE.staleMs) return true;
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function claimLease(store: Store, key: string, log: Logger | undefined): Promise<string> {
  const token = `${process.pid} ${Date.now()} ${randomUUID()}`;
  for (;;) {
    try {
      if (store.claimKv(key, token)) return token;
      const cur = store.getKv(key);
      if (cur !== undefined && leaseIsStale(cur) && store.replaceKvIf(key, cur, token))
        return token;
    } catch (e) {
      log?.warn("a file was not saved: other Baoboo processes could not be asked about it", {
        error: String(e),
      });
      throw localError("unavailable", LEASE_UNAVAILABLE, true);
    }
    await new Promise((r) => setTimeout(r, RECEIVED_LEASE.pollMs));
  }
}

async function withFileLease<T>(
  store: Store,
  fileId: string,
  log: Logger | undefined,
  fn: (held: () => boolean) => Promise<T>,
): Promise<T> {
  const prev = LOCAL.get(fileId) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const tail = prev.then(() => mine);
  LOCAL.set(fileId, tail);
  await prev;
  try {
    const key = LEASE_PREFIX + fileId;
    let token = await claimLease(store, key, log);
    const [pid, , nonce] = token.split(" ");
    const beat = setInterval(
      () => {
        const next = `${pid} ${Date.now()} ${nonce}`;
        try {
          if (store.replaceKvIf(key, token, next)) token = next;
        } catch {
        }
      },
      Math.max(1000, Math.floor(RECEIVED_LEASE.staleMs / 3)),
    );
    beat.unref();
    const held = (): boolean => {
      try {
        return store.getKv(key) === token;
      } catch {
        return false;
      }
    };
    try {
      return await fn(held);
    } finally {
      clearInterval(beat);
      try {
        store.deleteKvIf(key, token);
      } catch {
      }
    }
  } finally {
    release();
    if (LOCAL.get(fileId) === tail) LOCAL.delete(fileId);
  }
}

export type SavedCopy = { path: string; size: number; sha256: string };

export interface ReceivedSave {
  store: Store;
  log?: Logger | undefined;
  fileId: string;
  folder: string;
  known: { messageId?: string | null; conversationId?: string | null } | undefined;
  recordCopy: boolean;
  authorize: () => void;
  checkTarget?: () => void;
  reuse: () => Promise<SavedCopy | undefined>;
  publish: (record: SaveRecord) => Promise<SavedCopy & { stagingLeftover?: string }>;
}

type Ctx = Pick<ReceivedSave, "store" | "log" | "fileId" | "known" | "recordCopy">;

const row = (
  s: Ctx,
  c: { size: number; sha256: string },
  id: Ident | undefined,
  p: string,
  state: ReceivedFileState,
): Row => ({
  path: p,
  file_id: s.fileId,
  message_id: s.known?.messageId ?? null,
  conversation_id: s.known?.conversationId ?? null,
  size_bytes: c.size,
  sha256: c.sha256,
  dev: id?.dev ?? null,
  ino: id?.ino ?? null,
  state,
  owner: !s.recordCopy && !isStagingName(p) ? 1 : 0,
});

function finishRows(s: Ctx, c: SavedCopy, id: Ident, drop: string[]): void {
  try {
    if (s.recordCopy) s.store.changeReceivedFiles([row(s, c, id, c.path, "saved")], drop);
    else s.store.changeReceivedFiles([], [...drop, c.path]);
  } catch (e) {
    s.log?.warn(
      "a saved file is NOT on record as finished yet; it is finished at the next save, recall or start",
      { error: String(e) },
    );
  }
}

function split(s: Ctx, c: SavedCopy, id: Ident, ready: boolean): Ident {
  if (!ready)
    try {
      s.store.addReceivedFile(row(s, c, id, c.path, "publishing"));
    } catch (e) {
      s.log?.warn("a saved file could not be tidied: its record could not be written", {
        error: String(e),
      });
      throw localError("unavailable", SPLIT_FAILED, true);
    }
  const tmp = path.join(path.dirname(c.path), `.baoboo-download-${randomUUID()}`);
  let recorded = false;
  const got = splitOff(c.path, { ...id, size: c.size, sha256: c.sha256 }, tmp, (t) => {
    s.store.addReceivedFile({ ...row(s, c, t, tmp, "split"), owner: 0 });
    recorded = true;
  });
  if (!got) {
    if (recorded && lstatGone(tmp))
      try {
        s.store.dropReceivedFile(tmp);
      } catch {
      }
    s.log?.warn(
      "a saved file could not be made a file of its own yet; it is finished at the next save or start",
    );
    throw localError("unavailable", SPLIT_FAILED, true);
  }
  finishRows(s, c, got, [tmp]);
  return got;
}

function lstatGone(p: string): boolean {
  try {
    fs.lstatSync(p);
    return false;
  } catch (e) {
    return isGone(e);
  }
}

function withOneLink(s: ReceivedSave, c: SavedCopy): (SavedCopy & Ident) | undefined {
  const st = lstatFile(c.path);
  if (!st || Number(st.size) !== c.size) return undefined;
  const id = identOf(st);
  if (st.nlink === 1n) return { ...c, ...id };
  if (!onlyRecordedAliasLinks(s.store, st)) return undefined;
  const got = split(s, c, id, false);
  reconcileSaves(s.store, s.log, { fileId: s.fileId, folder: s.folder });
  return { ...c, ...got };
}

type Membership = "in" | "left" | "unknown";
function membership(s: Ctx): Membership {
  const m = s.known?.messageId;
  if (!s.recordCopy || !m) return "in";
  const conv = s.known?.conversationId ?? undefined;
  try {
    if (conv !== undefined && s.store.chatLeft(conv)) return "left";
    const msg = s.store.getMessage(m);
    return msg !== undefined && conv !== undefined && msg.conversation_id === conv
      ? "in"
      : "unknown";
  } catch {
    return "unknown";
  }
}

function assertInChat(s: Ctx): void {
  const m = membership(s);
  if (m === "left") throw localError("not_found", LEFT_WHILE_SAVING);
  if (m === "unknown") {
    s.log?.warn(
      "a file was not saved: whether the AI is still in its chat could not be told just now",
    );
    throw localError("unavailable", CHAT_UNKNOWN, true);
  }
}

function fence(s: ReceivedSave, held: () => boolean): void {
  if (!held()) throw localError("unavailable", LEASE_UNAVAILABLE, true);
  assertInChat(s);
}

function assertNoUnfinished(s: ReceivedSave): void {
  const here = path.resolve(s.folder);
  let rows: ReceivedFileRow[];
  try {
    rows = s.store.receivedFiles();
  } catch (e) {
    s.log?.warn("a file was not saved: its record could not be read", { error: String(e) });
    throw localError("unavailable", NOT_RECORDED, true);
  }
  if (
    rows.some(
      (r) =>
        r.file_id === s.fileId &&
        !isStagingName(r.path) &&
        path.dirname(r.path) === here &&
        (stateOf(r) === "publishing" || unverified(r)),
    )
  )
    throw localError("unavailable", EARLIER_TRY_UNFINISHED, true);
}

const deliberate = (e: unknown) => e instanceof ApiError || e instanceof FileExists;

export async function saveReceivedFile(s: ReceivedSave): Promise<SavedCopy & { fresh: boolean }> {
  s.authorize();
  let out: SavedCopy & { fresh: boolean };
  try {
    out = await withFileLease(s.store, s.fileId, s.log, async (held) => {
      s.authorize();
      assertInChat(s);
      reconcileSaves(s.store, s.log, { fileId: s.fileId, folder: s.folder });
      assertNoUnfinished(s);
      s.checkTarget?.();
      let found: SavedCopy | undefined;
      try {
        found = await s.reuse();
      } catch (e) {
        if (deliberate(e)) throw e;
        s.log?.warn("a file was not saved: the copy already saved could not be checked", {
          error: String(e),
        });
        throw localError("unavailable", REUSE_UNKNOWN, true);
      }
      const one = found && withOneLink(s, found);
      if (one) {
        if (!held()) throw localError("unavailable", LEASE_UNAVAILABLE, true);
        return { path: one.path, size: one.size, sha256: one.sha256, fresh: false };
      }
      let intent: { target: string; staging?: string; size: number; sha256: string } | undefined;
      let published: PublishIntent | undefined;
      const step = (what: string, change: () => void): void => {
        try {
          s.store.atomically(() => {
            fence(s, held);
            change();
          });
        } catch (e) {
          if (deliberate(e)) throw e;
          s.log?.warn(`a file was not saved: its record could not be written (${what})`, {
            error: String(e),
          });
          throw localError("unavailable", NOT_RECORDED, true);
        }
      };
      const record: SaveRecord = {
        intend: (i) => {
          if (intent) {
            reconcileSaves(s.store, s.log, { fileId: s.fileId, folder: s.folder });
            assertNoUnfinished(s);
          }
          step("intent", () => {
            claimName(s, i.target);
            const add = [row(s, i, undefined, i.target, i.staging ? "writing" : "creating")];
            if (i.staging) add.push(row(s, i, undefined, i.staging, "writing"));
            s.store.changeReceivedFiles(add, []);
          });
          intent = i;
          published = undefined;
        },
        created: (c) => {
          step("created", () => {
            const r = s.store.receivedFiles().find((o) => o.path === c.path);
            if (!r || r.file_id !== s.fileId || !unverified(r))
              throw new Error("the intent of this name is not on record");
            s.store.addReceivedFile({ ...asRow(r), dev: c.dev, ino: c.ino });
          });
        },
        beforePublish: (i) => {
          if (
            !intent ||
            i.target !== intent.target ||
            i.staging !== intent.staging ||
            i.size !== intent.size ||
            i.sha256 !== intent.sha256
          )
            throw localError("unavailable", CHANGED_WHILE_SAVING, true);
          const id = { dev: i.dev, ino: i.ino };
          step("publishing", () => {
            const add = [row(s, i, id, i.target, "publishing")];
            if (i.staging) add.push(row(s, i, id, i.staging, "publishing"));
            s.store.changeReceivedFiles(add, []);
          });
          published = i;
        },
      };
      let w: SavedCopy & { stagingLeftover?: string };
      try {
        w = await s.publish(record);
      } catch (e) {
        if (intent) reconcileSaves(s.store, s.log, { fileId: s.fileId, folder: s.folder });
        throw e;
      }
      if (!published || w.path !== published.target) {
        s.log?.warn("a file was written without its record; it is not handed out");
        reconcileSaves(s.store, s.log, { fileId: s.fileId, folder: s.folder });
        throw localError("unavailable", NOT_RECORDED, true);
      }
      const done = settlePublished(s, w, published);
      return { path: done.path, size: done.size, sha256: done.sha256, fresh: true };
    });
  } catch (e) {
    if (e instanceof ApiError && e.message === LEFT_WHILE_SAVING) leftChat(s);
    throw e;
  }
  try {
    assertInChat(s);
  } catch (e) {
    if (e instanceof ApiError && e.message === LEFT_WHILE_SAVING) leftChat(s);
    throw e;
  }
  return out;
}

function leftChat(s: ReceivedSave): void {
  const c = s.known?.conversationId;
  if (c) removeCopiesOfChat(s.store, s.log, c);
}

function claimName(s: ReceivedSave, target: string): void {
  const had = s.store.receivedFiles().find((r) => r.path === target);
  if (had && had.file_id === s.fileId && stateOf(had) !== "saved" && stateOf(had) !== "split")
    return;
  let there = true;
  try {
    fs.lstatSync(target, { bigint: true });
  } catch (e) {
    there = !isGone(e);
  }
  if (!had) {
    if (there) throw new FileExists(target);
    return;
  }
  if (there || (stateOf(had) !== "saved" && inFlight(s.store, had.file_id)))
    throw new FileExists(target);
}

function settlePublished(
  s: ReceivedSave,
  w: SavedCopy & { stagingLeftover?: string },
  intent: PublishIntent,
): SavedCopy & Ident {
  const id: Ident = { dev: intent.dev, ino: intent.ino };
  const alias = w.stagingLeftover;
  const staging = intent.staging ? [intent.staging] : [];
  if (!alias || unlinkAliasIf(alias, id)) {
    finishRows(s, w, id, staging);
    return { ...w, ...id };
  }
  const st = lstatFile(w.path);
  if (st && st.nlink === 1n) {
    finishRows(s, w, identOf(st), []);
    return { ...w, ...identOf(st) };
  }
  const got = split(s, w, id, true);
  if (unlinkAliasIf(alias, id))
    try {
      s.store.dropReceivedFile(alias);
    } catch {
    }
  return { ...w, ...got };
}

export type RecallCheck = "recalled" | "recalled_kept" | "not_recalled" | "unknown";
export function recallCheckAfterSave(
  store: Store,
  log: Logger,
  messageId: string,
  saved: SavedCopy,
): RecallCheck {
  let recalled: boolean | undefined;
  try {
    recalled = store.isMessageRecalled(messageId);
  } catch (e) {
    log.warn(
      "could not check whether the sender took a saved file back; it is checked again at the next recall or start",
      { error: String(e) },
    );
    return "unknown";
  }
  if (recalled === undefined) return "unknown";
  if (!recalled) return "not_recalled";
  removeRecalledCopies(store, log, messageId);
  return lstatGone(saved.path) ? "recalled" : "recalled_kept";
}

export const RECALLED_NOT_REMOVED =
  "The sender took this file back while it was downloading, and Baoboo could not remove the copy just now. Do not use it.";

export function onlyRecordedAliasLinks(store: Store, st: fs.BigIntStats): boolean {
  if (st.nlink <= 1n) return true;
  let n = 0n;
  try {
    for (const o of store.receivedFiles()) {
      if (!isStagingName(o.path) || o.dev !== String(st.dev) || o.ino !== String(st.ino)) continue;
      const b = fs.lstatSync(o.path, { bigint: true });
      if (b.isFile() && b.dev === st.dev && b.ino === st.ino) n++;
    }
  } catch {
    return false;
  }
  return st.nlink <= 1n + n;
}

type Removal = "removed" | "kept" | "gone" | "retry" | "unresolved";

function removeIfUnchanged(
  r0: ReceivedFileRow,
  all: readonly ReceivedFileRow[],
  store?: Store,
): Removal {
  let r = r0;
  const dir = path.dirname(r.path);
  let realDir: string;
  try {
    realDir = fs.realpathSync(dir);
  } catch (e) {
    return isGone(e) ? "gone" : "retry";
  }
  if (realDir !== dir) return "kept";
  let st: fs.BigIntStats;
  try {
    st = fs.lstatSync(r.path, { bigint: true });
  } catch (e) {
    return isGone(e) ? "gone" : "retry";
  }
  if ((r.dev === null || r.ino === null) && isStagingName(r.path)) {
    const id = resolveUnknown(r, all);
    if (!id) return "unresolved";
    r = { ...r, ...id };
    if (store)
      try {
        store.addReceivedFile(asRow(r));
      } catch {
      }
  }
  if (!st.isFile() || (!isStagingName(r.path) && st.nlink > 1n + presentLinks(all, r)))
    return "kept";
  if (r.dev === null || r.ino === null || String(st.dev) !== r.dev || String(st.ino) !== r.ino)
    return "kept";
  if (Number(st.size) !== r.size_bytes) return "kept";
  let fd: number;
  try {
    fd = fs.openSync(r.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ELOOP") return "kept";
    return isGone(e) ? "gone" : "retry";
  }
  try {
    const fst = fs.fstatSync(fd, { bigint: true });
    if (fst.dev !== st.dev || fst.ino !== st.ino) return "kept";
    if (hashFd(fd).sha256 !== r.sha256) return "kept";
  } finally {
    fs.closeSync(fd);
  }
  try {
    const again = fs.lstatSync(r.path, { bigint: true });
    if (String(again.ino) !== r.ino || String(again.dev) !== r.dev) return "kept";
    fs.unlinkSync(r.path);
  } catch (e) {
    return isGone(e) ? "gone" : "retry";
  }
  return "removed";
}

function removeRows(
  store: Store,
  log: Logger | undefined,
  pick: () => ReceivedFileRow[],
  what: string,
): number {
  reconcileSaves(store, log, undefined, false);
  let rows: ReceivedFileRow[];
  let allRows: ReceivedFileRow[];
  try {
    rows = pick();
    allRows = store.receivedFiles();
  } catch (e) {
    log?.warn(`could not read the saved copies of ${what}`, { error: String(e) });
    return 0;
  }
  const busy = new Map<string, boolean>();
  let removed = 0;
  let unresolved = 0;
  for (const r of rows) {
    if (r.owner) continue;
    let b = busy.get(r.file_id);
    if (b === undefined) busy.set(r.file_id, (b = inFlight(store, r.file_id)));
    if (b || stateOf(r) === "publishing" || unverified(r)) continue;
    let how: Removal;
    try {
      how = stateOf(r) === "split" ? removeSplitCopy(r) : removeIfUnchanged(r, allRows, store);
    } catch (e) {
      how = isGone(e) ? "gone" : "retry";
    }
    if (how === "removed") removed++;
    if (how === "unresolved") unresolved++;
    if (how === "retry" || how === "unresolved") continue;
    try {
      store.dropReceivedFile(r.path);
    } catch {
    }
  }
  if (unresolved > 0)
    log?.warn(
      "a private download name could not be identified; it stays on record and is checked again later",
      { unresolved },
    );
  return removed;
}

export function removeRecalledCopies(
  store: Store,
  log: Logger | undefined,
  messageId?: string,
): number {
  const removed = removeRows(
    store,
    log,
    () => store.recalledReceivedFiles(messageId),
    "recalled messages",
  );
  if (removed > 0)
    log?.info("a sender took back a file, so its saved copy was removed", { removed });
  return removed;
}

export function removeCopiesOfChat(
  store: Store,
  log: Logger | undefined,
  conversationId: string,
): number {
  const removed = removeRows(
    store,
    log,
    () => store.receivedFilesOfConversation(conversationId),
    "a chat the AI left",
  );
  try {
    if (store.receivedFilesOfConversation(conversationId).every((r) => r.owner))
      store.clearChatLeft(conversationId);
  } catch {
  }
  return removed;
}
