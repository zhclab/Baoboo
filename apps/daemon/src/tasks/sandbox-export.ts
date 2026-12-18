// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TASK_LIMITS } from "@baoboo/protocol";
import { SECRET_FILE_NAMES } from "../session-bind/guard.js";
import { scanBytesForOthers } from "../mcp/file-scan.js";
import { messageTypeFor, mimeFor } from "../mcp/files.js";
import { OUTBOX } from "./sandbox-copy.js";

export interface ExportEntry {
  rel: string;
  name?: string;
  size?: number;
  sha256?: string;
  state: "sent" | "held" | "skipped";
  reason?: string;
  file?: string;
}

const mediaByHeader = (file: string): boolean => messageTypeFor(file, mimeFor(file)) !== "file";

export function safeName(n: string): string {
  const bad = (c: number): boolean =>
    c < 0x20 ||
    (c >= 0x7f && c <= 0x9f) ||
    (c >= 0x200b && c <= 0x200f) ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069) ||
    c === 0x2f ||
    c === 0x5c ||
    c === 0x3a;
  const s = [...n.normalize("NFC")]
    .map((ch) => (bad(ch.codePointAt(0)!) ? "_" : ch))
    .join("")
    .replace(/^\.+/, "_")
    .slice(0, 120);
  return s === "" ? "file" : s;
}

export function exportOutbox(
  work: string,
  exportDir: string,
  limits: {
    files?: number;
    fileBytes?: number;
    taskBytes?: number;
    depth?: number;
  } = {},
): ExportEntry[] {
  const maxFiles = limits.files ?? TASK_LIMITS.export_files_max;
  const maxFile = limits.fileBytes ?? TASK_LIMITS.export_file_max_bytes;
  const maxTask = limits.taskBytes ?? TASK_LIMITS.export_task_max_bytes;
  const maxDepth = limits.depth ?? TASK_LIMITS.export_depth_max;
  const out: ExportEntry[] = [];
  const box = path.join(work, OUTBOX);
  let bst: fs.Stats;
  try {
    bst = fs.lstatSync(box);
  } catch {
    return out;
  }
  if (!bst.isDirectory() || bst.isSymbolicLink())
    return [{ rel: OUTBOX, state: "skipped", reason: "not_a_folder" }];
  fs.mkdirSync(exportDir, { recursive: true, mode: 0o700 });
  const found: string[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    let names: string[];
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      const r = rel ? `${rel}/${n}` : n;
      let st: fs.Stats;
      try {
        st = fs.lstatSync(path.join(dir, n));
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) out.push({ rel: r, state: "skipped", reason: "symlink" });
      else if (st.isDirectory()) {
        if (depth >= maxDepth) out.push({ rel: r, state: "skipped", reason: "too_deep" });
        else walk(path.join(dir, n), r, depth + 1);
      } else if (!st.isFile()) out.push({ rel: r, state: "skipped", reason: "not_a_file" });
      else found.push(r);
    }
  };
  walk(box, "", 1);
  const used = new Set<string>();
  let total = 0;
  let count = 0;
  for (const rel of found) {
    if (count >= maxFiles) {
      out.push({ rel, state: "skipped", reason: "too_many_files" });
      continue;
    }
    let fd: number;
    try {
      fd = fs.openSync(
        path.join(box, rel),
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
      );
    } catch {
      out.push({ rel, state: "skipped", reason: "cannot_open" });
      continue;
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) {
        out.push({ rel, state: "skipped", reason: "not_a_file" });
        continue;
      }
      if (st.nlink !== 1) {
        out.push({ rel, state: "skipped", reason: "hard_link" });
        continue;
      }
      if (st.size > maxFile) {
        out.push({ rel, state: "skipped", reason: "too_large" });
        continue;
      }
      if (total + st.size > maxTask) {
        out.push({ rel, state: "skipped", reason: "task_limit" });
        continue;
      }
      const buf = Buffer.alloc(Math.min(st.size, maxFile) + 1);
      let got = 0;
      for (;;) {
        const n = fs.readSync(fd, buf, got, buf.length - got, null);
        if (n === 0) break;
        got += n;
        if (got >= buf.length) break;
      }
      if (got > maxFile || got !== st.size) {
        out.push({ rel, state: "skipped", reason: "changed_while_read" });
        continue;
      }
      const data = buf.subarray(0, got);
      const base = safeName(path.basename(rel));
      let name = base;
      for (let k = 2; used.has(name.toLowerCase()); k++) {
        const ext = path.extname(base);
        name = `${base.slice(0, base.length - ext.length)}-${k}${ext}`;
      }
      used.add(name.toLowerCase());
      const dst = path.join(exportDir, name);
      fs.writeFileSync(dst, data, { mode: 0o600, flag: "wx" });
      const sha256 = crypto.createHash("sha256").update(data).digest("hex");
      const scan = SECRET_FILE_NAMES.test(rel)
        ? ({ ok: false, why: "secret" } as const)
        : scanBytesForOthers(data, { media: mediaByHeader(dst) });
      const secret = !scan.ok;
      total += got;
      count++;
      out.push({
        rel,
        name,
        size: got,
        sha256,
        state: secret ? "held" : "sent",
        ...(scan.ok ? {} : { reason: scan.why }),
        file: dst,
      });
    } finally {
      fs.closeSync(fd);
    }
  }
  return out;
}

function plainParents(root: string, rel: string): boolean {
  let d = root;
  for (const part of rel.split("/").slice(0, -1)) {
    if (part === "" || part === "." || part === "..") return false;
    d = path.join(d, part);
    try {
      const st = fs.lstatSync(d);
      if (!st.isDirectory() || st.isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function clearExported(work: string, entries: readonly ExportEntry[]): number {
  const box = path.join(work, OUTBOX);
  try {
    const st = fs.lstatSync(box);
    if (!st.isDirectory() || st.isSymbolicLink()) return 0;
    if (fs.realpathSync(box) !== path.join(fs.realpathSync(work), OUTBOX)) return 0;
  } catch {
    return 0;
  }
  let n = 0;
  for (const e of entries) {
    if (e.rel === OUTBOX || e.rel.startsWith("/") || e.rel.split("/").includes("..")) continue;
    if (!plainParents(box, e.rel)) continue;
    const p = path.join(box, e.rel);
    try {
      const st = fs.lstatSync(p);
      if (st.isDirectory() && !st.isSymbolicLink()) continue;
      fs.unlinkSync(p);
      n++;
    } catch {
    }
  }
  return n;
}
