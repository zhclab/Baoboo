// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { expandHome, userHome } from "../core/host-paths.js";
import path from "node:path";
import { scanSecrets } from "../session-bind/secrets.js";

export interface ShellPathOptions {
  home?: string | undefined;
}

export interface ShellToken {
  text: string;
  start: number;
  end: number;
}

const OPERATOR = /[\s;&|<>()]/;

export function shellWords(cmd: string): ShellToken[] {
  const out: ShellToken[] = [];
  let i = 0;
  while (i < cmd.length) {
    if (OPERATOR.test(cmd[i]!)) {
      i++;
      continue;
    }
    const wordStart = i;
    let plainEnd = -1;
    let quote: { open: number; close: number } | undefined;
    let parts = 0;
    let broken = false;
    while (i < cmd.length && !OPERATOR.test(cmd[i]!)) {
      const c = cmd[i]!;
      if (c === "'" || c === '"') {
        const close = cmd.indexOf(c, i + 1);
        if (close < 0) {
          broken = true;
          i = cmd.length;
          break;
        }
        const inner = cmd.slice(i + 1, close);
        if (c === '"' && /[\\$`]/.test(inner)) broken = true;
        quote = { open: i, close };
        parts++;
        i = close + 1;
      } else {
        while (i < cmd.length && !OPERATOR.test(cmd[i]!) && cmd[i] !== "'" && cmd[i] !== '"') i++;
        parts++;
        plainEnd = i;
      }
    }
    if (broken || parts !== 1) continue;
    if (quote)
      out.push({
        text: cmd.slice(quote.open + 1, quote.close),
        start: quote.open + 1,
        end: quote.close,
      });
    else if (plainEnd > wordStart)
      out.push({ text: cmd.slice(wordStart, plainEnd), start: wordStart, end: plainEnd });
  }
  return out;
}

const NAME_CHAR = /^[\p{L}\p{N}._+@ -]+$/u;
const partKind = (p: string): "word" | "num" | "code" | "bad" | "empty" =>
  p === ""
    ? "empty"
    :
      (/^\p{Lu}?\p{Ll}+$/u.test(p) || /^\p{Lo}+$/u.test(p)) && p.length <= 12
      ? "word"
      : /^\p{Lu}+$/u.test(p) && p.length <= 6
        ? "word"
        : /^\d+$/.test(p) && p.length <= 8
          ? "num"
          : /^[\p{L}\p{N}]+$/u.test(p) && p.length <= 4
            ? "code"
            : "bad";
const plainNames = (names: readonly string[]): boolean => {
  let codes = 0;
  let digits = 0;
  let total = 0;
  for (const seg of names) {
    if (seg.length === 0 || seg.length > 32) return false;
    total += seg.length;
    for (const part of seg.split(/[-_. +@]/)) {
      const k = partKind(part);
      if (k === "bad") return false;
      if (k === "code") codes++;
      if (k === "num") digits += part.length;
    }
  }
  return codes <= 1 && digits <= 12 && total <= 40;
};

const NO_LOOKUP_ROOTS: ReadonlySet<string> = new Set([
  "net",
  "Network",
  "Volumes",
  "mnt",
  "media",
  "dev",
  "proc",
  "sys",
  "System",
  ...(process.platform === "darwin" ? ["home"] : []),
]);

const FORGIVEN: ReadonlySet<string> = new Set(["keyword_near_high_entropy"]);

export function isPlainPath(token: string, o: ShellPathOptions = {}): boolean {
  if (!/^(?:\/|~\/)/.test(token)) return false;
  if (!NAME_CHAR.test(token.replace(/^~?\//, "").replace(/\//g, ""))) return false;
  const abs = expandHome(token, o.home ?? userHome());
  const segs = abs.split("/").filter(Boolean);
  if (segs.some((s) => s === ".." || s === ".")) return false;
  if (NO_LOOKUP_ROOTS.has(segs[0] ?? "")) return false;
  if (scanSecrets(token).kinds.some((k) => !FORGIVEN.has(k))) return false;
  let at = path.resolve(abs);
  const missing: string[] = [];
  for (;;) {
    let st: fs.Stats | undefined;
    try {
      st = fs.statSync(at);
    } catch {
      st = undefined;
    }
    if (st) {
      if (at === path.parse(at).root) return false;
      if (missing.length > 0 && !st.isDirectory()) return false;
      return missing.length <= 2 && plainNames(missing);
    }
    missing.unshift(path.basename(at));
    const up = path.dirname(at);
    if (up === at) return false;
    at = up;
  }
  return false;
}

export function plainPathTokens(cmd: string, o: ShellPathOptions = {}): ShellToken[] {
  return shellWords(cmd).filter((t) => isPlainPath(t.text, o));
}

const MARK = (i: number): string => `<path:${i}>`;

export function withShellPathsAside<T>(
  text: string,
  f: (t: string) => T,
  put: (result: T, back: (s: string) => string) => T,
  o: ShellPathOptions & { plain?: boolean } = {},
): T {
  const found: string[] = [];
  const aside = (cmd: string): string => {
    if (cmd.includes("<path:")) return cmd;
    let out = "";
    let at = 0;
    for (const t of plainPathTokens(cmd, o)) {
      out += cmd.slice(at, t.start) + MARK(found.length);
      found.push(t.text);
      at = t.end;
    }
    return out + cmd.slice(at);
  };
  let changed = text;
  if (o.plain) changed = aside(text);
  else {
    try {
      const obj: unknown = JSON.parse(text);
      if (
        typeof obj === "object" &&
        obj !== null &&
        !Array.isArray(obj) &&
        typeof (obj as { command?: unknown }).command === "string" &&
        JSON.stringify(obj) === text
      ) {
        const a = aside((obj as { command: string }).command);
        if (found.length > 0) changed = JSON.stringify({ ...obj, command: a });
      }
    } catch {
    }
  }
  if (found.length === 0) return f(text);
  const back = (s: string): string => found.reduce((t, p, i) => t.split(MARK(i)).join(p), s);
  return put(f(changed), back);
}
