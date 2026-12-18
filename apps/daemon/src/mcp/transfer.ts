// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { LIMITS } from "@baoboo/protocol";
import { ApiError } from "../api/errors.js";
import { tempDir } from "../core/host-paths.js";
import { isWriteStalled, writeAllSync } from "../core/write-all.js";

export const DEFAULT_MAX_BYTES = LIMITS.file_max_bytes;
export const OTHER_ANSWER_MAX_BYTES = 1024 * 1024;

export const TRANSFER_DEFAULTS = {
  stallMs: 30_000,
  partCapMs: 30 * 60_000,
  fileCapMs: 6 * 3600_000,
  attempts: 3,
} as const;

const UNSEEN_FLOOR_BYTES_PER_S = 16 * 1024;
const OS_BUFFER_MAX = 8 * 1024 * 1024;

export interface TransferOptions {
  stallMs?: number;
  partCapMs?: number;
  fileDeadline?: number;
  attempts?: number;
  retryDelayMs?: number;
  whole?: boolean;
  maxBytes?: number;
  toDisk?: boolean;
}

export interface TransferRequest {
  url: string | (() => Promise<string>);
  method: "GET" | "PUT";
  headers?: Record<string, string>;
  body?: Uint8Array;
}

const MAX_REDIRECTS = 5;

export function redirectAllowed(from: string, to: string): boolean {
  const a = new URL(from).protocol;
  const b = new URL(to).protocol;
  return b === "https:" || (b === "http:" && a === "http:");
}

interface Received {
  chunks: Buffer[];
  bytes: number;
  fd?: number;
  etag?: string;
  total?: number;
}

export interface TransferResult {
  status: number;
  file: boolean;
  header(name: string): string | undefined;
  body: Uint8Array;
  spool?: { path: string; size: number; discard(): void };
}

const triedAgain = (status: number) => status >= 500 || [408, 425, 429].includes(status);

export const uploadStored = (status: number) => [200, 201, 204].includes(status);

export class TransferError extends ApiError {
  constructor(message: string, retryable = false) {
    super({ code: "unavailable", message, retryable, status: 0 });
    this.name = "TransferError";
  }
}

type Why =
  | { kind: "stall" }
  | { kind: "part_cap" }
  | { kind: "file_cap" }
  | { kind: "network"; cause: string }
  | { kind: "cut" }
  | { kind: "bad_answer"; cause: string }
  | { kind: "too_big" }
  | { kind: "disk"; code?: string; stalled?: boolean };

const diskWhy = (e: unknown): Why => ({
  kind: "disk",
  ...(isWriteStalled(e) ? { stalled: true } : {}),
  ...(typeof (e as NodeJS.ErrnoException | undefined)?.code === "string"
    ? { code: (e as NodeJS.ErrnoException).code }
    : {}),
});

const retryableWhy = (w: Why): boolean => w.kind === "disk" && w.stalled === true;

const minutes = (ms: number) => {
  if (ms >= 3600_000) return `${Math.round(ms / 3600_000)} hours`;
  const n = Math.max(1, Math.round(ms / 60_000));
  return `${n} ${n === 1 ? "minute" : "minutes"}`;
};
const seconds = (ms: number) => {
  const n = Math.max(1, Math.round(ms / 1000));
  return `${n} ${n === 1 ? "second" : "seconds"}`;
};

function sentence(w: Why, o: { stallMs: number; partCapMs: number }, tries: number): string {
  const after = tries > 1 ? ` (tried ${tries} times)` : "";
  switch (w.kind) {
    case "stall":
      return `The file store stopped moving data for ${seconds(o.stallMs)}, so the transfer was stopped${after}. Try again later.`;
    case "part_cap":
      return `The file store was too slow: a part of the file did not finish within ${minutes(o.partCapMs)}${after}. Try again later.`;
    case "file_cap":
      return "The file store was too slow: the file did not finish within the time allowed for one file. Try again later.";
    case "network":
      return `The file store could not be reached (${w.cause})${after}. Try again later.`;
    case "cut":
      return `The connection to the file store was cut before the transfer finished${after}. Try again later.`;
    case "bad_answer":
      return `The file store sent a wrong answer (${w.cause})${after}. Try again later.`;
    case "too_big":
      return "The file store sent more data than this file can hold, so the transfer was stopped.";
    case "disk":
      if (w.stalled)
        return "This computer stopped taking the file while it arrived (its disk took no more data for a moment). Try again in a moment.";
      if (w.code === "ENOSPC" || w.code === "EDQUOT")
        return "This computer is out of disk space, so the file could not be kept while it arrived. Free some space, then try again.";
      if (w.code === "EROFS")
        return "This computer could not keep the file while it arrived: the disk it uses for incoming files is read-only. Ask the owner to check this computer, then try again.";
      return "This computer could not keep the file while it arrived. Try again; if it keeps happening, ask the owner to check this computer's disk.";
  }
}

function once(
  req: TransferRequest & { url: string },
  stallMs: number,
  capAt: number,
  fileAt: number,
  got: Received | undefined,
  maxBytes: number,
): Promise<TransferResult> {
  return new Promise((resolve, reject) => {
    const u = new URL(req.url);
    const lib = u.protocol === "https:" ? https : http;
    let last = Date.now();
    let done = false;
    let handedOffAt: number | undefined;
    let answering = false;
    const moved = () => (last = Date.now());
    const end = (e: Why | null, r?: TransferResult) => {
      if (done) return;
      done = true;
      clearInterval(watch);
      if (e) {
        r0.destroy();
        reject(e);
      } else {
        if (req.body && handedOffAt === undefined) r0.destroy();
        resolve(r!);
      }
    };
    const headers: Record<string, string | number> = { ...(req.headers ?? {}) };
    if (req.body) headers["content-length"] = req.body.length;
    const resuming = !!got && got.bytes > 0 && !!got.etag && got.total !== undefined;
    if (resuming) {
      headers.range = `bytes=${got.bytes}-`;
      headers["if-match"] = got.etag!;
    }
    const emptySpool = (): Why | null => {
      if (got?.fd === undefined) return null;
      try {
        fs.ftruncateSync(got.fd, 0);
        return null;
      } catch (e) {
        return diskWhy(e);
      }
    };
    const forget = (): Why | null => {
      if (got) Object.assign(got, { chunks: [], bytes: 0, etag: undefined, total: undefined });
      return emptySpool();
    };
    const r0 = lib.request(u, { method: req.method, headers }, (res) => {
      answering = true;
      moved();
      const status = res.statusCode ?? 0;
      const restart = (cause: string) => {
        const disk = forget();
        res.destroy();
        end(disk ?? { kind: "bad_answer", cause });
      };
      const tooBig = () => {
        res.destroy();
        end({ kind: "too_big" });
      };
      const declared = Number(res.headers["content-length"]);
      const known = Number.isSafeInteger(declared) && declared >= 0 ? declared : undefined;
      const isFile = !!got && (status === 200 || status === 206);
      const before = status === 206 ? (got?.bytes ?? 0) : 0;
      if (isFile && known !== undefined && before + known > maxBytes) return tooBig();
      if (isFile) {
        const coding = res.headers["content-encoding"]?.toLowerCase();
        if (coding && coding !== "identity")
          return restart("it sent the file in a form that cannot be checked");
        const framing = res.headers["transfer-encoding"];
        const chunked = framing !== undefined && /^\s*chunked\s*$/i.test(framing);
        if (framing !== undefined && !chunked)
          return restart("it sent the file in a form that cannot be checked");
        if (status === 200 && known === undefined && !chunked)
          return restart("it did not say how long the file is");
      }
      let keep: Received | undefined;
      if (got && status === 200) {
        const tag = res.headers.etag;
        Object.assign(got, {
          chunks: [],
          bytes: 0,
          etag: tag && /^"[^"]*"$/.test(tag) ? tag : undefined,
          total: known,
        });
        const disk = emptySpool();
        if (disk) {
          res.destroy();
          return end(disk);
        }
        keep = got;
      } else if (got && status === 206) {
        const m = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers["content-range"] ?? "");
        if (!resuming || !m || Number(m[1]) !== got.bytes || Number(m[2]) !== got.total)
          return restart("it sent the wrong part of the file");
        if (res.headers.etag !== undefined && res.headers.etag !== got.etag)
          return restart("the file changed during the download");
        keep = got;
      } else if (resuming && (status === 412 || status === 416))
        return restart("the file changed during the download");
      const chunks: Buffer[] = [];
      let other = 0;
      const finish = () =>
        end(null, {
          status: keep ? 200 : status,
          file: !!keep,
          header: (n) => {
            const v = res.headers[n.toLowerCase()];
            return Array.isArray(v) ? v[0] : v;
          },
          body: new Uint8Array(Buffer.concat(keep ? keep.chunks : chunks)),
        });
      res.on("data", (c: Buffer) => {
        moved();
        if (keep) {
          if (keep.bytes + c.length > maxBytes) return tooBig();
          if (keep.fd !== undefined) {
            try {
              writeAllSync(keep.fd, c, 0, c.length, keep.bytes);
            } catch (e) {
              res.destroy();
              return end(diskWhy(e));
            }
          } else keep.chunks.push(c);
          keep.bytes += c.length;
          return;
        }
        const room = OTHER_ANSWER_MAX_BYTES - other;
        chunks.push(c.subarray(0, room));
        other += Math.min(room, c.length);
        if (c.length >= room) {
          finish();
          res.destroy();
        }
      });
      res.on("end", () => {
        if (keep?.total !== undefined && keep.bytes !== keep.total)
          return restart("the file arrived incomplete");
        finish();
      });
      res.on("error", () => end({ kind: "cut" }));
    });
    r0.on("error", (e) => {
      if ((e as { code?: string }).code?.startsWith("HPE_")) {
        const disk = forget();
        return end(
          disk ?? { kind: "bad_answer", cause: "it sent an answer that could not be read" },
        );
      }
      end(answering ? { kind: "cut" } : { kind: "network", cause: e.message });
    });
    const watch = setInterval(
      () => {
        const now = Date.now();
        if (now >= fileAt) end({ kind: "file_cap" });
        else if (now >= capAt) end({ kind: "part_cap" });
        else {
          const quiet =
            handedOffAt !== undefined && !answering
              ? Math.max(
                  stallMs,
                  Math.ceil(
                    (Math.min(req.body?.length ?? 0, OS_BUFFER_MAX) / UNSEEN_FLOOR_BYTES_PER_S) *
                      1000,
                  ),
                )
              : stallMs;
          if (now - last >= quiet) end({ kind: "stall" });
        }
      },
      Math.max(20, Math.min(1000, Math.floor(stallMs / 4))),
    );
    const body = req.body;
    if (!body) return void r0.end();
    const PIECE = 64 * 1024;
    let at = 0;
    const next = () => {
      while (!done && at < body.length) {
        const piece = body.subarray(at, at + PIECE);
        at += piece.length;
        if (!r0.write(piece, () => moved()))
          return void r0.once("drain", () => {
            moved();
            next();
          });
      }
      if (!done) {
        r0.end();
        handedOffAt = Date.now();
      }
    };
    r0.on("socket", () => moved());
    next();
  });
}

async function follow(
  req: TransferRequest,
  first: string,
  stallMs: number,
  capAt: number,
  fileAt: number,
  got: Received | undefined,
  maxBytes: number,
): Promise<TransferResult> {
  let url = first;
  for (let hops = 0; ; hops++) {
    const r = await once({ ...req, url }, stallMs, capAt, fileAt, got, maxBytes);
    const followed = [301, 302, 307, 308].includes(r.status) || (r.status === 303 && !req.body);
    const to = r.header("location");
    if (!followed || !to) return r;
    if (hops >= MAX_REDIRECTS)
      throw new TransferError(
        "The file store sent the transfer on too many times, so it was stopped. Try again later.",
      );
    let next: string | undefined;
    try {
      next = new URL(to, url).href;
    } catch {
    }
    if (!next || !redirectAllowed(url, next))
      throw new TransferError(
        "The file store sent the transfer to an address Baoboo does not use, so it was stopped for safety. If it happens again, tell your owner.",
      );
    url = next;
  }
}

export async function transfer(
  req: TransferRequest,
  o: TransferOptions = {},
): Promise<TransferResult> {
  const opt = {
    stallMs: o.stallMs ?? TRANSFER_DEFAULTS.stallMs,
    partCapMs: o.partCapMs ?? TRANSFER_DEFAULTS.partCapMs,
    attempts: Math.max(1, o.attempts ?? TRANSFER_DEFAULTS.attempts),
  };
  const fileAt = o.fileDeadline ?? Date.now() + TRANSFER_DEFAULTS.fileCapMs;
  const maxBytes = o.maxBytes ?? DEFAULT_MAX_BYTES;
  const got: Received | undefined = req.method === "GET" ? { chunks: [], bytes: 0 } : undefined;
  let spoolDir: string | undefined;
  const removeSpool = (dir: string) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  };
  const discard = () => {
    if (got?.fd !== undefined) {
      try {
        fs.closeSync(got.fd);
      } catch {
      }
      got.fd = undefined;
    }
    if (spoolDir) removeSpool(spoolDir);
    spoolDir = undefined;
  };
  if (got && o.toDisk) {
    let dir: string;
    try {
      dir = fs.mkdtempSync(path.join(tempDir(), "baoboo-dl-"));
    } catch (e) {
      const why = diskWhy(e);
      throw new TransferError(sentence(why, opt, 1), retryableWhy(why));
    }
    try {
      got.fd = fs.openSync(path.join(dir, "file"), "wx+", 0o600);
    } catch (e) {
      try {
        fs.rmdirSync(dir);
      } catch {
      }
      const why = diskWhy(e);
      throw new TransferError(sentence(why, opt, 1), retryableWhy(why));
    }
    spoolDir = dir;
  }
  try {
    const r = await attempts();
    if (spoolDir && got?.fd !== undefined && r.file) {
      const size = got.bytes;
      const fd = got.fd;
      got.fd = undefined;
      try {
        fs.closeSync(fd);
      } catch (e) {
        const why = diskWhy(e);
        throw new TransferError(sentence(why, opt, 1), retryableWhy(why));
      }
      const dir = spoolDir;
      return {
        ...r,
        spool: {
          path: path.join(dir, "file"),
          size,
          discard: () => removeSpool(dir),
        },
      };
    }
    discard();
    return r;
  } catch (e) {
    discard();
    throw e;
  }
  async function attempts(): Promise<TransferResult> {
    let why: Why = { kind: "network", cause: "no answer" };
    let lastAnswer: TransferResult | undefined;
    for (let i = 1; i <= opt.attempts; i++) {
      const url = typeof req.url === "string" ? req.url : await req.url();
      const capAt = o.whole ? fileAt : Math.min(Date.now() + opt.partCapMs, fileAt);
      try {
        const r = await follow(req, url, opt.stallMs, capAt, fileAt, got, maxBytes);
        if (!triedAgain(r.status) || i === opt.attempts) return r;
        lastAnswer = r;
      } catch (e) {
        if (e instanceof TransferError) throw e;
        why =
          e && typeof e === "object" && "kind" in e
            ? (e as Why)
            : { kind: "network", cause: e instanceof Error ? e.message : String(e) };
        if (why.kind === "file_cap" || why.kind === "too_big" || why.kind === "disk")
          throw new TransferError(sentence(why, opt, i), retryableWhy(why));
        if (i === opt.attempts) throw new TransferError(sentence(why, opt, i));
      }
      await new Promise((r) => setTimeout(r, (o.retryDelayMs ?? 1000) * i));
    }
    if (lastAnswer) return lastAnswer;
    throw new TransferError(sentence(why, opt, opt.attempts));
  }
}

export function servedRecord(h: { get(name: string): string | null }): {
  sizeBytes?: number;
  sha256?: string;
} {
  const size = h.get("baoboo-size-bytes");
  const sha = h.get("baoboo-sha256");
  return {
    ...(size !== null && /^\d{1,13}$/.test(size) ? { sizeBytes: Number(size) } : {}),
    ...(sha !== null && /^[0-9a-f]{64}$/i.test(sha) ? { sha256: sha.toLowerCase() } : {}),
  };
}

export const SPOOL_STALE_MS = 24 * 3600_000;

export function sweepStaleSpools(now = Date.now(), maxAgeMs = SPOOL_STALE_MS): number {
  let removed = 0;
  try {
    const root = tempDir();
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || !e.name.startsWith("baoboo-dl-")) continue;
      const p = path.join(root, e.name);
      try {
        if (now - fs.statSync(p).mtimeMs < maxAgeMs) continue;
        fs.rmSync(p, { recursive: true, force: true });
        removed++;
      } catch {
      }
    }
  } catch {
  }
  return removed;
}
