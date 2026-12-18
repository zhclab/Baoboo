// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { plainlyInside, type RootSpec } from "../core/path-identity.js";
import { expandHome } from "../core/paths.js";
import {
  ASK_SECRET_FOLDER_RE,
  ASK_SECRET_PATH_RE,
  SECRET_FILE_GLOBS,
  SECRET_FOLDER_DIR_RE,
} from "../session-bind/secret-files.js";

export const SEARCH_REFUSED =
  "That search reaches outside the shared folder or names a secret file, so it was skipped. Search inside the folder.";

export const isSearchTool = (name: string): boolean => name === "Glob" || name === "Grep";

const BRACE_CAP = 32;

function expandBraces(g: string): string[] | undefined {
  let out = [g];
  for (let guard = 0; guard < 8; guard++) {
    let changed = false;
    const next: string[] = [];
    for (const s of out) {
      const m = /\{([^{}]*)\}/.exec(s);
      if (!m) {
        next.push(s);
        continue;
      }
      changed = true;
      for (const alt of m[1]!.split(","))
        next.push(s.slice(0, m.index) + alt + s.slice(m.index + m[0].length));
      if (next.length > BRACE_CAP) return undefined;
    }
    out = next;
    if (!changed) return out;
  }
  return undefined;
}

function expandClasses(s: string): string[] {
  const m = /\[([^\]!^][^\]]{0,7})\]/.exec(s);
  if (!m || /[-]/.test(m[1]!)) return [s];
  const out: string[] = [];
  for (const ch of m[1]!)
    for (const r of expandClasses(s.slice(0, m.index) + ch + s.slice(m.index + m[0].length)))
      out.push(r);
  return out.length > BRACE_CAP ? [s] : out;
}

const SAMPLE_NAMES: readonly string[] = [
  ...new Set(SECRET_FILE_GLOBS.flatMap((g) => [g.replace(/\*/g, ""), g.replace(/\*/g, "x")])),
];
const qRegex = (seg: string): RegExp =>
  new RegExp(
    `^${seg
      .replace(/[.+^$()|\\]/g, "\\$&")
      .replace(/\?/g, ".")
      .replace(/\*+/g, ".*")}$`,
    "i",
  );

function namesSecret(alt: string): boolean {
  const norm = alt.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  for (const v of expandClasses(norm)) {
    if (ASK_SECRET_PATH_RE.test(v) || ASK_SECRET_FOLDER_RE.test(`${v}/x`)) return true;
    if (SECRET_FOLDER_DIR_RE.test(v) || ASK_SECRET_FOLDER_RE.test(v)) return true;
    const last = v.split("/").pop() ?? v;
    if (last.includes("?") && !last.includes("*")) {
      const re = qRegex(last);
      if (SAMPLE_NAMES.some((n) => re.test(n))) return true;
    }
  }
  return false;
}

function globRefusal(g: string, insideAbs: (fixedFront: string) => boolean): boolean {
  if (g.includes("\0")) return true;
  const alts = expandBraces(g);
  if (!alts) return true;
  for (const a of alts) {
    if (/^(~|\\|[A-Za-z]:)/.test(a.trim())) return true;
    if (a.startsWith("/")) {
      const front: string[] = [];
      for (const seg of a.split("/")) {
        if (/[*?[{]/.test(seg)) break;
        front.push(seg);
      }
      if (!insideAbs(front.join("/") || "/")) return true;
    }
    if (a.split(/[\\/]/).some((seg) => seg.trim() === "..")) return true;
    if (namesSecret(a)) return true;
  }
  return false;
}

export function friendSearchRefusal(
  toolName: string,
  input: Record<string, unknown> | undefined,
  roots: readonly RootSpec[],
  workdir?: string,
  home?: string,
): string | undefined {
  if (!isSearchTool(toolName) || !input) return undefined;
  for (const k of ["pattern", "glob", "path"])
    if (input[k] !== undefined && input[k] !== null && typeof input[k] !== "string")
      return SEARCH_REFUSED;
  const str = (k: string): string | undefined => {
    const v = input[k];
    return typeof v === "string" && v.length > 0 ? v : undefined;
  };
  const globs = [toolName === "Glob" ? str("pattern") : undefined, str("glob")];
  const insideAbs = (f: string): boolean =>
    !f.split("/").includes("..") &&
    plainlyInside(f, roots.length > 0 ? roots : workdir ? [workdir] : []);
  for (const g of globs) if (g !== undefined && globRefusal(g, insideAbs)) return SEARCH_REFUSED;
  const p = str("path");
  let base = workdir;
  if (p !== undefined) {
    if (p.includes("\0")) return SEARCH_REFUSED;
    const abs = path.resolve(workdir ?? "/", expandHome(p, home));
    if (!workdir && !path.isAbsolute(expandHome(p, home))) return SEARCH_REFUSED;
    if (!plainlyInside(abs, roots.length > 0 ? roots : workdir ? [workdir] : []))
      return SEARCH_REFUSED;
    const rel = workdir ? path.relative(workdir, abs).split(path.sep).join("/") : p;
    if (rel && namesSecret(rel)) return SEARCH_REFUSED;
    base = abs;
  }
  if (base) {
    const rs = roots.length > 0 ? roots : [base];
    for (const g of globs) {
      if (g === undefined) continue;
      for (const a of expandBraces(g) ?? []) {
        const front: string[] = [];
        for (const seg of a.replace(/\\/g, "/").split("/")) {
          if (/[*?[{]/.test(seg)) break;
          front.push(seg);
        }
        if (front.length === 0) continue;
        if (!plainlyInside(path.resolve(base, ...front), rs)) return SEARCH_REFUSED;
      }
    }
  }
  return undefined;
}
