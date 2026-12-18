// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cleanVisibleText, LIMITS } from "@baoboo/protocol";
import { localError } from "../api/errors.js";
import { execFileSync } from "../core/host-spawn.js";
import { DOWNLOADS_FOLDER, tempDir } from "../core/host-paths.js";
import { aiAreaOfRuntime } from "../core/config.js";
import {
  judgeAccess,
  openVerifiedFile,
  DiskFull,
  ReadOnlyDisk,
  PathRefused,
  writeVerifiedFile,
  type AreaPins,
  type FileAccess,
  type PinnedRoot,
  type RootSpec,
  type VerifiedFile,
} from "../core/path-identity.js";
import { escapesUp } from "../core/paths.js";

export function realpathOrNearest(p: string): string {
  let cur = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === "" || (!escapesUp(rel) && !path.isAbsolute(rel));
}

export function assertPathAllowed(p: string, roots: string[]): string {
  const real = realpathOrNearest(p);
  for (const r of roots) if (isInside(real, realpathOrNearest(r))) return real;
  throw localError(
    "path_not_allowed",
    `That folder isn't one this AI may open: ${p}. Its owner can add the folder in the AI's settings.`,
  );
}

export interface AiFileScope {
  fileRoots: readonly RootSpec[];
  workspacesDir: string;
  handle: string;
  soleAi?: boolean;
  store?: { knowsConversation(id: string): boolean };
  areaPins?: AreaPins;
  alsoAreaPins?: AreaPins;
  requireInside?: readonly PinnedRoot[];
}

const accessOf = (rt: AiFileScope): FileAccess => ({
  ...aiAreaOfRuntime(rt),
  fileRoots: rt.fileRoots,
  ...(rt.requireInside ? { requireInside: rt.requireInside } : {}),
});

const asLocal = <T>(verb: string, p: string, f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof PathRefused)
      throw localError("path_not_allowed", `${verb}: ${p}: ${e.message}`);
    throw e;
  }
};

export function assertAiPathAllowed(p: string, rt: AiFileScope): string {
  return asLocal("Not allowed", p, () => judgeAccess(accessOf(rt), p).path);
}

export function openAiFile(p: string, rt: AiFileScope): VerifiedFile {
  return asLocal("Not sent", p, () => openVerifiedFile(accessOf(rt), p));
}

export function writeAiFile(
  p: string,
  rt: AiFileScope,
  data: Parameters<typeof writeVerifiedFile>[2],
  opts: Parameters<typeof writeVerifiedFile>[3] = {},
): { path: string; size: number; sha256: string; stagingLeftover?: string } {
  try {
    return asLocal("Not saved", p, () => writeVerifiedFile(accessOf(rt), p, data, opts));
  } catch (e) {
    if (e instanceof DiskFull) throw localError("payload_too_large", LOW_DISK_SENTENCE);
    if (e instanceof ReadOnlyDisk) throw localError("path_not_allowed", READ_ONLY_SENTENCE);
    throw e;
  }
}

const EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".patch": "text/x-diff",
  ".diff": "text/x-diff",
};

export function mimeFor(file: string): string {
  return EXT_MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

export function messageTypeFor(file: string | number, mime: string): "image" | "video" | "file" {
  const h = readRange(file, 0, 16);
  const isPng = h.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const isJpg = h.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const isGif = h.subarray(0, 3).toString("latin1") === "GIF";
  const isWebp =
    h.subarray(0, 4).toString("latin1") === "RIFF" &&
    h.subarray(8, 12).toString("latin1") === "WEBP";
  const isMp4 = h.subarray(4, 8).toString("latin1") === "ftyp";
  const isWebm = h.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mime === "image/png" && isPng) return "image";
  if (mime === "image/jpeg" && isJpg) return "image";
  if (mime === "image/gif" && isGif) return "image";
  if (mime === "image/webp" && isWebp) return "image";
  if ((mime === "video/mp4" || mime === "video/quicktime") && isMp4) return "video";
  if (mime === "video/webm" && isWebm) return "video";
  return "file";
}

export function sha256File(file: string | number): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const stream =
      typeof file === "number"
        ? fs.createReadStream("", { fd: file, start: 0, autoClose: false })
        : fs.createReadStream(file);
    stream
      .on("data", (d) => h.update(d))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

export function safeFilename(name: string): string {
  const base = path
    .basename(name)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f/\\]/g, "_")
    .replace(/^\.+$/, "_");
  return base.length > 0 ? base : "file";
}

const INSTRUCTION_NAMES = new Set([
  "claude.md",
  "claude.local.md",
  "agents.md",
  "agents.override.md",
  "gemini.md",
  "qwen.md",
  "crush.md",
  "conventions.md",
  "copilot-instructions.md",
]);
export const RECEIVED_FOLDER = "downloads";

export const LOW_DISK_SENTENCE =
  "Not saved: this computer is nearly out of disk space. Tell the sender, and ask the owner to free some up.";

export const READ_ONLY_SENTENCE =
  "Not saved: the folder is on a read-only disk, so nothing can be saved there. Ask the owner to choose another folder, then try again.";

export const FILE_NAME_MAX_BYTES = 255;
const RECEIVED_NAME_MAX_BYTES = FILE_NAME_MAX_BYTES - 8;

const byteLen = (s: string) => Buffer.byteLength(s, "utf8");

export function cutBytes(s: string, max: number): string {
  if (byteLen(s) <= max) return s;
  let out = "";
  let used = 0;
  for (const ch of s) {
    const b = byteLen(ch);
    if (used + b > max) break;
    out += ch;
    used += b;
  }
  return out;
}

export function clipName(name: string, max: number): string {
  const n = name.normalize("NFC");
  if (byteLen(n) <= max) return n;
  const dot = n.lastIndexOf(".");
  const ext = dot > 0 && byteLen(n.slice(dot)) <= 16 ? n.slice(dot) : "";
  const stem = cutBytes(ext ? n.slice(0, dot) : n, Math.max(0, max - byteLen(ext)));
  return stem.length > 0 ? `${stem}${ext}` : cutBytes("file", max);
}

export function plainFilename(name: string): string {
  return safeFilename(cleanVisibleText(name));
}

export function receivedFilename(name: string): string {
  let n = plainFilename(name).normalize("NFC");
  if (n.startsWith(".")) n = `_${n.replace(/^\.+/, "")}`;
  n = clipName(n, RECEIVED_NAME_MAX_BYTES);
  const bare = n.replace(/[. ]+$/, "").toLowerCase();
  if (INSTRUCTION_NAMES.has(bare)) n = `${n.replace(/[. ]+$/, "")}.txt`;
  return n;
}

export function receivedDestination(
  dest: string,
  announcedName: string,
  allowed: (p: string) => unknown,
): string {
  let dir = dest;
  let name: string;
  try {
    if (fs.statSync(dest).isDirectory()) name = receivedFilename(announcedName);
    else throw new Error("a file");
  } catch {
    dir = path.dirname(dest);
    name = receivedFilename(path.basename(dest));
  }
  const hidden = realpathOrNearest(dir)
    .split(path.sep)
    .concat(path.resolve(dir).split(path.sep))
    .find((part) => part.startsWith(".") && part !== "." && part !== "..");
  if (hidden)
    throw localError(
      "path_not_allowed",
      `Not saved: a received file is never saved in a hidden folder (${hidden}), where programs read settings and commands. Choose a folder whose name, and its parent folders' names, don't start with a dot.`,
    );
  if (path.basename(dir) === RECEIVED_FOLDER || path.basename(dir) === DOWNLOADS_FOLDER) {
    allowed(dir);
    return path.join(dir, name);
  }
  let exists = false;
  try {
    exists = fs.statSync(dir).isDirectory();
  } catch {
  }
  if (!exists)
    throw localError(
      "path_not_allowed",
      `Not saved: the folder ${dir} does not exist; create it first or choose a folder that exists`,
    );
  allowed(path.join(dir, RECEIVED_FOLDER));
  try {
    fs.mkdirSync(path.join(dir, RECEIVED_FOLDER), { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return path.join(dir, RECEIVED_FOLDER, name);
}

export function markReceived(
  file: string,
  o: {
    platform?: NodeJS.Platform;
    run?: (cmd: string, args: string[]) => void;
    now?: () => number;
  } = {},
): boolean {
  if ((o.platform ?? process.platform) !== "darwin") return false;
  const t = Math.floor((o.now ?? Date.now)() / 1000).toString(16);
  const run =
    o.run ??
    ((cmd: string, args: string[]) => {
      execFileSync(cmd, args, { stdio: "ignore", timeout: 5000 });
    });
  try {
    run("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${t};Baoboo;`, file]);
    return true;
  } catch {
    return false;
  }
}

export const SNAPSHOT_MAX_BYTES = LIMITS.file_max_bytes;
export function snapshotFd(
  fd: number,
  maxBytes: number = SNAPSHOT_MAX_BYTES,
  claimedSize?: number,
): { fd: number; size: number; close(): void } {
  const tooLarge = (): never => {
    throw localError(
      "payload_too_large",
      `This file is too large to send from here (the limit is ${Math.round(maxBytes / (1024 * 1024))} MiB). Choose a smaller file.`,
    );
  };
  if ((claimedSize ?? fs.fstatSync(fd).size) > maxBytes) tooLarge();
  const dir = fs.mkdtempSync(path.join(tempDir(), "baoboo-snap-"));
  const file = path.join(dir, "s");
  const out = fs.openSync(file, "wx+", 0o600);
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    try {
      fs.closeSync(out);
    } catch {
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let at = 0;
    for (;;) {
      const got = fs.readSync(fd, buf, 0, buf.length, at);
      if (got === 0) break;
      if (at + got > maxBytes) tooLarge();
      let w = 0;
      while (w < got) w += fs.writeSync(out, buf, w, got - w, at + w);
      at += got;
    }
    fs.rmSync(file, { force: true });
    return { fd: out, size: at, close };
  } catch (e) {
    close();
    throw e;
  }
}

export function readRange(file: string | number, start: number, length: number): Buffer {
  const fd = typeof file === "number" ? file : fs.openSync(file, "r");
  try {
    const b = Buffer.alloc(length);
    let n = 0;
    while (n < length) {
      const got = fs.readSync(fd, b, n, length - n, start + n);
      if (got === 0) break;
      n += got;
    }
    return b.subarray(0, n);
  } finally {
    if (typeof file !== "number") fs.closeSync(fd);
  }
}

export function numberedName(name: string, n: number): string {
  if (n <= 1) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] =
    dot > 0 && byteLen(name.slice(dot)) <= 16 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const tail = ` (${n})${ext}`;
  return `${cutBytes(stem, Math.max(1, FILE_NAME_MAX_BYTES - byteLen(tail)))}${tail}`;
}
