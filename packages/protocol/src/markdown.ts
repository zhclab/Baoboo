// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export type Inline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string; emph?: "bold" | "italic" }
  | { kind: "link"; text: string; href: string }
  | { kind: "bold"; text: string }
  | { kind: "italic"; text: string };

export type Block =
  | { kind: "para"; inline: Inline[] }
  | { kind: "heading"; inline: Inline[] }
  | { kind: "bullet"; marker: string; inline: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "quote"; inline: Inline[] }
  | { kind: "rule" }
  | { kind: "table"; header: Inline[][]; rows: Inline[][][]; align: Align[]; more: number };
export type Align = "left" | "center" | "right";

export function inlinesOf(b: Block): Inline[][] {
  if (b.kind === "code" || b.kind === "rule") return [];
  if (b.kind === "table") return [...b.header, ...b.rows.flat()];
  return [b.inline];
}

const MAX_INLINE = 2000;
const MAX_PARSED = 65536;
const MAX_MEMO = 256;

const INLINE =
  /(`{1,16})([^`]|[^`][\s\S]{0,500}?[^`])\1(?!`)|(?<!(?![\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF])[\p{L}\p{N}])([hH][tT][tT][pP][sS]?:\/\/[^\s<>`]{1,2048})|\*\*(?=\S)([\s\S]{0,200}?\S)\*\*|(?<![\p{L}\p{N}_])__(?=\S)([\s\S]{0,200}?\S)__(?![\p{L}\p{N}_])|(?<![*\p{L}\p{N}])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\p{L}\p{N}])|(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/gu;

const CJK_END =
  /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65]/;

const CODE_ONLY = /(`{1,16})([^`]|[^`][\s\S]{0,500}?[^`])\1(?!`)/g;

function emphasised(kind: "bold" | "italic", inner: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of inner.matchAll(CODE_ONLY)) {
    if (m.index > last) out.push({ kind, text: inner.slice(last, m.index) });
    out.push({ kind: "code", text: m[1]!.length > 1 ? m[2]!.trim() : m[2]!, emph: kind });
    last = m.index + m[0].length;
  }
  if (!out.length) return [{ kind, text: inner }];
  if (last < inner.length) out.push({ kind, text: inner.slice(last) });
  return out;
}

function linkOf(raw: string): { text: string; href: string } | null {
  const text = trimUrl(raw);
  try {
    const u = new URL(text);
    if (
      (u.protocol !== "http:" && u.protocol !== "https:") ||
      u.hostname === "" ||
      u.username ||
      u.password
    )
      return null;
    if (!/^[\x21-\x7e]+$/.test(text)) return null;
    const typed = text
      .replace(/^https?:\/\//i, "")
      .split(/[/?#]/)[0]!
      .replace(/:\d*$/, "");
    if (typed.toLowerCase().replace(/\.$/, "") !== u.hostname.replace(/\.$/, "")) return null;
    return { text, href: u.href };
  } catch {
    return null;
  }
}

function trimUrl(u: string): string {
  let open = 0;
  let close = 0;
  for (const c of u) {
    if (c === "(") open++;
    else if (c === ")") close++;
  }
  let end = u.length;
  while (end > 0) {
    const c = u[end - 1]!;
    if (".,;:!?*_'\"]".includes(c))
      end--;
    else if (c === ")" && close > open) {
      end--;
      close--;
    } else break;
  }
  return u.slice(0, end);
}

export function parseInline(s: string): Inline[] {
  if (s.length <= MAX_INLINE) return parseInlineChunk(s);
  const out: Inline[] = [];
  let at = 0;
  const end = Math.min(s.length, MAX_PARSED);
  while (at < end) {
    let to = Math.min(end, at + MAX_INLINE);
    if (to < end) {
      const sp = Math.max(s.lastIndexOf(" ", to - 1), s.lastIndexOf("\n", to - 1));
      if (sp > at + MAX_INLINE / 2) to = sp + 1;
    }
    out.push(...parseInlineChunk(s.slice(at, to)));
    at = to;
  }
  if (end < s.length) out.push({ kind: "text", text: s.slice(end) });
  return out;
}

function parseInlineChunk(s: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    const at = m.index;
    let len = m[0].length;
    if (m[3] !== undefined) {
      let raw = m[3];
      const bad = raw.search(/[^\x21-\x7e]/);
      if (bad >= 0) {
        if (!CJK_END.test(raw[bad]!)) continue;
        raw = raw.slice(0, bad);
      }
      const link = linkOf(raw);
      if (!link || !/^https?:\/\/[^/?#\s]/i.test(link.text)) continue;
      len = link.text.length;
      if (at > last) out.push({ kind: "text", text: s.slice(last, at) });
      out.push({ kind: "link", ...link });
    } else {
      if (at > last) out.push({ kind: "text", text: s.slice(last, at) });
      if (m[2] !== undefined)
        out.push({ kind: "code", text: m[1]!.length > 1 ? m[2].trim() : m[2] });
      else if (m[4] !== undefined || m[5] !== undefined)
        out.push(...emphasised("bold", (m[4] ?? m[5])!));
      else out.push(...emphasised("italic", (m[6] ?? m[7])!));
    }
    last = at + len;
  }
  if (last < s.length) out.push({ kind: "text", text: s.slice(last) });
  return out;
}

const BULLET = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const LINK = /\[([^\]\n]{1,200})\]\((\S{1,500}?)\)/g;

const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TASK = /^\[([ xX])\]\s+(\S.*)$/;
const SEP_CELL = /^\s*:?-+:?\s*$/;
const MAX_ROWS = 200;
const MAX_COLS = 12;

function splitRow(line: string): string[] {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|") && !l.endsWith("\\|")) l = l.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < l.length; i++) {
    const c = l[i]!;
    if (c === "\\" && l[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (c === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

const unlink = (_m: string, text: string, url: string) => `${text} (${url})`;

function unlinked(s: string): string {
  if (!s.includes("](")) return s;
  let out = "";
  let last = 0;
  for (const m of s.matchAll(CODE_ONLY)) {
    out += s.slice(last, m.index).replace(LINK, unlink) + m[0];
    last = m.index + m[0].length;
  }
  return out + s.slice(last).replace(LINK, unlink);
}

const memo = new Map<string, Block[]>();

export function clearMarkdownMemo(): void {
  memo.clear();
}

export function parseMarkdown(src: string): Block[] {
  if (src.length <= 64) return parseMarkdownUncached(src);
  const hit = memo.get(src);
  if (hit) return hit;
  const blocks = parseMarkdownUncached(src);
  if (memo.size >= MAX_MEMO) memo.delete(memo.keys().next().value!);
  memo.set(src, blocks);
  return blocks;
}

function parseMarkdownUncached(full: string): Block[] {
  const src = full.length > MAX_PARSED ? full.slice(0, MAX_PARSED) : full;
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "para", inline: parseInline(unlinked(para.join("\n"))) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence && !(fence[1]![0] === "`" && fence[2]!.includes("`")) && i + 1 < lines.length) {
      const mark = fence[1]!;
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j]!.trim();
        if (
          /^ {0,3}\S/.test(lines[j]!) &&
          t.length >= mark.length &&
          t === mark[0]!.repeat(t.length)
        ) {
          end = j;
          break;
        }
      }
      flush();
      blocks.push({ kind: "code", text: lines.slice(i + 1, end).join("\n") });
      i = end;
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }
    const next = lines[i + 1];
    if (line.includes("|") && next !== undefined && next.includes("-")) {
      const head = splitRow(line);
      const sep = splitRow(next);
      if (
        head.length === sep.length &&
        head.length <= MAX_COLS &&
        (head.length > 1 || (line.trim().startsWith("|") && next.trim().startsWith("|"))) &&
        sep.every((c) => SEP_CELL.test(c))
      ) {
        flush();
        const cell = (c: string) => parseInline(unlinked(c));
        const rows: Inline[][][] = [];
        let j = i + 2;
        let more = 0;
        while (j < lines.length && lines[j]!.trim() !== "" && lines[j]!.includes("|")) {
          if (rows.length < MAX_ROWS) {
            const r = splitRow(lines[j]!);
            rows.push(head.map((_, k) => cell(r[k] ?? "")));
          } else more++;
          j++;
        }
        blocks.push({
          kind: "table",
          header: head.map(cell),
          rows,
          more,
          align: sep.map((c) => {
            const t = c.trim();
            return t.startsWith(":") && t.endsWith(":")
              ? "center"
              : t.endsWith(":")
                ? "right"
                : "left";
          }),
        });
        i = j - 1;
        continue;
      }
    }
    const q = QUOTE.exec(line);
    if (q) {
      flush();
      const parts = [q[1]!.replace(/^(\s*>)+\s?/, "")];
      while (i + 1 < lines.length) {
        const n = QUOTE.exec(lines[i + 1]!);
        if (!n) break;
        parts.push(n[1]!.replace(/^(\s*>)+\s?/, ""));
        i++;
      }
      blocks.push({ kind: "quote", inline: parseInline(unlinked(parts.join("\n"))) });
      continue;
    }
    const h = line.length <= MAX_INLINE ? HEADING.exec(line) : null;
    if (h) {
      flush();
      blocks.push({ kind: "heading", inline: parseInline(unlinked(h[1]!)) });
      continue;
    }
    const b = BULLET.exec(line);
    if (b) {
      flush();
      const ordered = /\d/.test(b[2]!);
      const task = ordered ? null : TASK.exec(b[3]!);
      blocks.push({
        kind: "bullet",
        marker: `${"  ".repeat(Math.min(3, Math.floor(b[1]!.length / 2)))}${task ? (task[1] === " " ? "☐" : "☑") : ordered ? b[2]!.replace(")", ".") : "•"} `,
        inline: parseInline(unlinked(task ? task[2]! : b[3]!)),
      });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    para.push(line);
  }
  flush();
  if (src !== full)
    blocks.push({ kind: "para", inline: [{ kind: "text", text: full.slice(MAX_PARSED) }] });
  return blocks;
}

export function plainMarkdown(src: string): string {
  return plainBlocks(parseMarkdown(src));
}

export function plainBlocks(blocks: Block[]): string {
  return blocks
    .flatMap((b): string[] => {
      const text = (l: Inline[]) => l.map((x) => x.text).join("");
      switch (b.kind) {
        case "code":
          return [b.text];
        case "rule":
          return [];
        case "table":
          return [b.header, ...b.rows].map((r) => r.map(text).join(" | "));
        case "bullet":
          return [b.marker.trimStart() + text(b.inline)];
        default:
          return [text(b.inline)];
      }
    })
    .join("\n");
}
