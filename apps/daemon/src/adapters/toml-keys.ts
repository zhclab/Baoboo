// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

const WS = /[ \t\r\n]/;

function stringEnd(t: string, i: number): number {
  const q = t[i]!;
  const triple = t.startsWith(q.repeat(3), i);
  const close = triple ? q.repeat(3) : q;
  for (let p = i + close.length; p < t.length; p++) {
    if (q === '"' && t[p] === "\\") p++;
    else if (t.startsWith(close, p)) {
      let end = p + close.length;
      while (triple && t[end] === q) end++;
      return end;
    } else if (!triple && t[p] === "\n") return p;
  }
  return t.length;
}

function commentEnd(t: string, i: number): number {
  const n = t.indexOf("\n", i);
  return n < 0 ? t.length : n;
}

export function tomlComments(t: string): { at: number[]; open: boolean } {
  const at: number[] = [];
  let open = false;
  let i = 0;
  while (i < t.length) {
    const c = t[i]!;
    if (c === "#") {
      at.push(i);
      i = commentEnd(t, i);
    } else if (c === '"' || c === "'") {
      const end = stringEnd(t, i);
      const close = t.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      open ||= end === t.length && !(end - i >= 2 * close.length && t.endsWith(close));
      i = end;
    } else i++;
  }
  return { at, open };
}

function longEscape(escape: string, hex: string | undefined): string {
  const code = hex === undefined ? NaN : parseInt(hex, 16);
  return code <= 0x10ffff ? JSON.stringify(String.fromCodePoint(code)).slice(1, -1) : escape;
}

function keyAt(t: string, i: number): { parts: string[]; end: number } {
  const parts: string[] = [];
  for (;;) {
    while (t[i] === " " || t[i] === "\t") i++;
    if (t[i] === '"' || t[i] === "'") {
      const end = stringEnd(t, i);
      const raw = t.slice(i, end);
      let part = raw.slice(1, -1);
      if (raw[0] === '"')
        try {
          part = JSON.parse(raw.replace(/\\(?:U([0-9A-Fa-f]{8})|.)/g, longEscape)) as string;
        } catch {
        }
      parts.push(part);
      i = end;
    } else {
      const bare = /^[A-Za-z0-9_-]*/.exec(t.slice(i))![0];
      parts.push(bare);
      i += bare.length;
    }
    while (t[i] === " " || t[i] === "\t") i++;
    if (t[i] !== ".") return { parts, end: i };
    i++;
  }
}

function valueEnd(t: string, i: number): number {
  let depth = 0;
  while (i < t.length) {
    const c = t[i]!;
    if (c === '"' || c === "'") i = stringEnd(t, i);
    else if (c === "#") i = commentEnd(t, i);
    else if (c === "\n" && depth <= 0) return i;
    else {
      if (c === "[" || c === "{") depth++;
      else if (c === "]" || c === "}") depth--;
      i++;
    }
  }
  return i;
}

const startsWith = (long: string[], short: string[]): boolean =>
  short.every((k, i) => long[i] === k);

export function tomlDefines(text: string, path: string[]): "entry" | "closed" | undefined {
  let table: string[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    const c = text[i]!;
    if (WS.test(c)) i++;
    else if (c === "#") i = commentEnd(text, i);
    else if (c === "[") {
      const array = text[i + 1] === "[";
      const k = keyAt(text, i + (array ? 2 : 1));
      table = k.parts;
      if (startsWith(table, path)) return "entry";
      if (array && startsWith(path, table)) return "closed";
      i = commentEnd(text, k.end);
    } else {
      const k = keyAt(text, i);
      const full = [...table, ...k.parts];
      if (startsWith(full, path)) return "entry";
      if (startsWith(path, full)) return "closed";
      i = Math.max(valueEnd(text, k.end + 1), i + 1);
    }
  }
  return undefined;
}
