// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM_64 = 0xcffaedfe;
const MH_MAGIC = 0xfeedface;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const LC_REQ_DYLD = 0x80000000;
const LC_LOAD_DYLIB = 0xc;
const LC_LOAD_WEAK_DYLIB = (0x18 | LC_REQ_DYLD) >>> 0;
const LC_REEXPORT_DYLIB = (0x1f | LC_REQ_DYLD) >>> 0;
const LC_LOAD_UPWARD_DYLIB = (0x23 | LC_REQ_DYLD) >>> 0;
const LC_RPATH = (0x1c | LC_REQ_DYLD) >>> 0;
const DYLIB_CMDS = new Set([
  LC_LOAD_DYLIB,
  LC_LOAD_WEAK_DYLIB,
  LC_REEXPORT_DYLIB,
  LC_LOAD_UPWARD_DYLIB,
]);
const MAX_HEADER = 4 * 1024 * 1024;

export interface MachOLinks {
  dylibs: string[];
  rpaths: string[];
}

const cstr = (b: Buffer, at: number, end: number): string => {
  const z = b.indexOf(0, at);
  return b.toString("utf8", at, z < 0 || z > end ? end : z);
};

function thinLinks(b: Buffer, off: number): MachOLinks | undefined {
  if (b.length < off + 32) return undefined;
  const magic = b.readUInt32LE(off);
  if (magic !== MH_MAGIC_64 && magic !== MH_MAGIC) return undefined;
  const header = magic === MH_MAGIC_64 ? 32 : 28;
  const ncmds = b.readUInt32LE(off + 16);
  let p = off + header;
  const out: MachOLinks = { dylibs: [], rpaths: [] };
  for (let i = 0; i < ncmds; i++) {
    if (p + 8 > b.length) return undefined;
    const cmd = b.readUInt32LE(p);
    const size = b.readUInt32LE(p + 4);
    if (size < 8 || p + size > b.length) return undefined;
    if (DYLIB_CMDS.has(cmd)) out.dylibs.push(cstr(b, p + b.readUInt32LE(p + 8), p + size));
    else if (cmd === LC_RPATH) out.rpaths.push(cstr(b, p + b.readUInt32LE(p + 8), p + size));
    p += size;
  }
  return out;
}

export function machOLinks(
  file: string,
  read: (f: string) => Buffer = readHead,
): MachOLinks | undefined {
  let b: Buffer;
  try {
    b = read(file);
  } catch {
    return undefined;
  }
  if (b.length < 8) return undefined;
  const be = b.readUInt32BE(0);
  if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
    const n = b.readUInt32BE(4);
    const all: MachOLinks = { dylibs: [], rpaths: [] };
    for (let i = 0; i < n && i < 16; i++) {
      const e = 8 + i * (be === FAT_MAGIC ? 20 : 32);
      if (e + 16 > b.length) break;
      const off = be === FAT_MAGIC ? b.readUInt32BE(e + 8) : Number(b.readBigUInt64BE(e + 8));
      const t = thinLinks(b, off);
      if (t) {
        all.dylibs.push(...t.dylibs);
        all.rpaths.push(...t.rpaths);
      }
    }
    return all;
  }
  if (b.readUInt32LE(0) === MH_MAGIC_64 || b.readUInt32LE(0) === MH_MAGIC || be === MH_CIGAM_64)
    return thinLinks(b, 0);
  return undefined;
}

function readHead(file: string): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const first = Buffer.alloc(8);
    fs.readSync(fd, first, 0, 8, 0);
    const be = first.readUInt32BE(0);
    let size = MAX_HEADER;
    if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
      const n = Math.min(first.readUInt32BE(4), 16);
      const tbl = Buffer.alloc(8 + n * 32);
      fs.readSync(fd, tbl, 0, tbl.length, 0);
      let maxOff = 0;
      for (let i = 0; i < n; i++) {
        const e = 8 + i * (be === FAT_MAGIC ? 20 : 32);
        const off = be === FAT_MAGIC ? tbl.readUInt32BE(e + 8) : Number(tbl.readBigUInt64BE(e + 8));
        maxOff = Math.max(maxOff, off);
      }
      size = Math.min(maxOff + MAX_HEADER, 256 * 1024 * 1024);
    }
    const st = fs.fstatSync(fd);
    const b = Buffer.alloc(Math.min(size, st.size));
    fs.readSync(fd, b, 0, b.length, 0);
    return b;
  } finally {
    fs.closeSync(fd);
  }
}

export function shebang(file: string): { interp: string; arg?: string } | undefined {
  let head: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const b = Buffer.alloc(256);
      const n = fs.readSync(fd, b, 0, 256, 0);
      head = b.toString("utf8", 0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
  if (!head.startsWith("#!")) return undefined;
  const parts = head.slice(2).split("\n")[0]!.trim().split(/\s+/);
  if (!parts[0]) return undefined;
  return { interp: parts[0], ...(parts[1] ? { arg: parts[1] } : {}) };
}

const realOr = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
const isFile = (p: string): boolean => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

export function onPath(name: string, PATH: string | undefined): string | undefined {
  for (const d of (PATH ?? "").split(":").filter(Boolean)) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (isFile(p)) return p;
    } catch {
    }
  }
  return undefined;
}

export function programRuntimeFiles(
  program: string,
  env: { PATH?: string | undefined } = {},
): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const addFile = (p: string): void => {
    out.add(p);
    out.add(realOr(p));
  };
  const visitImage = (image: string, exe: string, depth: number): void => {
    const real = realOr(image);
    if (seen.has(real) || depth > 64) return;
    seen.add(real);
    const links = machOLinks(real);
    if (!links) return;
    const sub = (p: string, loader: string): string =>
      p
        .replace(/^@loader_path(?=\/|$)/, path.dirname(loader))
        .replace(/^@executable_path(?=\/|$)/, path.dirname(exe));
    const rpaths = links.rpaths.map((r) => sub(r, real));
    for (const d of links.dylibs) {
      let cands: string[];
      if (d.startsWith("@rpath/"))
        cands = rpaths.map((r) => path.join(r, d.slice("@rpath/".length)));
      else cands = [sub(d, real)];
      const hit = cands.find(isFile);
      if (!hit) continue;
      out.add(hit);
      addFile(path.normalize(hit));
      visitImage(path.normalize(hit), exe, depth + 1);
    }
  };
  const visitProgram = (p: string, depth: number): void => {
    if (depth > 4) return;
    addFile(p);
    const real = realOr(p);
    const sb = shebang(real);
    if (sb) {
      const interp =
        path.basename(sb.interp) === "env" && sb.arg ? onPath(sb.arg, env.PATH) : sb.interp;
      if (interp) visitProgram(interp, depth + 1);
      return;
    }
    visitImage(real, real, 0);
  };
  visitProgram(program, 0);
  return [...out];
}
