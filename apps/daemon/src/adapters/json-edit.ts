// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

interface Member {
  key: string;
  keyStart: number;
  value: Node;
  comma?: number;
}
interface Node {
  start: number;
  end: number;
  members?: Member[];
}

function skip(t: string, i: number): number {
  for (;;) {
    if (/\s/.test(t[i] ?? "")) i++;
    else if (t.startsWith("//", i)) while (i < t.length && t[i] !== "\n") i++;
    else if (t.startsWith("/*", i)) i = t.indexOf("*/", i + 2) + 2;
    else return i;
  }
}

function stringEnd(t: string, i: number): number {
  for (i++; t[i] !== '"'; i++) if (t[i] === "\\") i++;
  return i + 1;
}

function node(t: string, i: number): Node {
  const start = skip(t, i);
  const c = t[start];
  if (c === '"') return { start, end: stringEnd(t, start) };
  if (c === "{" || c === "[") {
    const members: Member[] = [];
    let p = skip(t, start + 1);
    while (t[p] !== "}" && t[p] !== "]") {
      let member: Member;
      if (c === "{") {
        const keyEnd = stringEnd(t, p);
        const value = node(t, skip(t, keyEnd) + 1);
        member = { key: JSON.parse(t.slice(p, keyEnd)) as string, keyStart: p, value };
        members.push(member);
      } else member = { key: "", keyStart: p, value: node(t, p) };
      p = skip(t, member.value.end);
      if (t[p] === ",") {
        member.comma = p;
        p = skip(t, p + 1);
      }
    }
    return { start, end: p + 1, ...(c === "{" ? { members } : {}) };
  }
  let p = start;
  while (p < t.length && !/[\s,}\]/]/.test(t[p]!)) p++;
  return { start, end: p };
}

const find = (o: Node, key: string): number => o.members?.map((m) => m.key).lastIndexOf(key) ?? -1;

function objectAt(t: string, path: string[]): Node | undefined {
  let cur = node(t, t.charCodeAt(0) === 0xfeff ? 1 : 0);
  for (const k of path) {
    const i = find(cur, k);
    if (i < 0) return undefined;
    cur = cur.members![i]!.value;
  }
  return cur.members ? cur : undefined;
}

export function isEmptyObject(t: string, path: string[]): boolean {
  const o = objectAt(t, path);
  return !!o && !t.slice(o.start + 1, o.end - 1).trim();
}

function spaceBefore(t: string, from: number, to: number): number {
  let kept = from;
  for (let p = from; p < to;) {
    const next = skip(t, p);
    if (next === p) kept = ++p;
    else {
      for (; p < next; p++) {
        if (t[p] !== "/") continue;
        const block = t[p + 1] === "*";
        p = t.indexOf(block ? "*/" : "\n", p + 2) + (block ? 1 : 0);
        kept = p + 1;
      }
    }
  }
  return kept;
}

const indentOf = (t: string, i: number): string =>
  /^[ \t]*/.exec(t.slice(t.lastIndexOf("\n", i) + 1))![0];

export function setMember(text: string, path: string[], value: unknown): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? "  ";
  let depth = path.length - 1;
  let obj: Node | undefined;
  while (depth >= 0 && !(obj = objectAt(text, path.slice(0, depth)))) depth--;
  if (!obj) return text;
  const key = path[depth]!;
  const v = path.slice(depth + 1).reduceRight<unknown>((acc, k) => ({ [k]: acc }), value);
  const inner = text.slice(obj.start + 1, obj.end - 1);
  const oneLine = !inner.includes("\n") && obj.members!.length > 0;
  const ci = indentOf(text, obj.start);
  const ind = ci + unit;
  const show = (at: string): string =>
    oneLine
      ? JSON.stringify(v)
      : JSON.stringify(v, null, unit)
          .split("\n")
          .join(eol + at);
  const i = find(obj, key);
  if (i >= 0) {
    const m = obj.members![i]!;
    return (
      text.slice(0, m.value.start) + show(indentOf(text, m.keyStart)) + text.slice(m.value.end)
    );
  }
  const member = `${JSON.stringify(key)}:${oneLine ? "" : " "}${show(ind)}`;
  const added = oneLine
    ? `${member},`
    : obj.members!.length > 0
      ? `${eol}${ind}${member},`
      : `${eol}${ind}${member}${eol}${ci}`;
  return text.slice(0, obj.start + 1) + added + text.slice(obj.start + 1);
}

export function removeMember(text: string, path: string[]): string {
  const obj = objectAt(text, path.slice(0, -1));
  const i = obj ? find(obj, path[path.length - 1]!) : -1;
  if (!obj || i < 0) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const m = obj.members![i]!;
  const end = m.value.end;
  const a = spaceBefore(text, i > 0 ? obj.members![i - 1]!.value.end : obj.start + 1, m.keyStart);
  const cut = (...ranges: Array<[number, number]>): string =>
    ranges.sort((x, y) => y[0] - x[0]).reduce((s, [x, y]) => s.slice(0, x) + s.slice(y), text);
  if (m.comma !== undefined)
    return /^\s*$/.test(text.slice(end, m.comma))
      ? cut([a, m.comma + 1])
      : cut([a, end], [m.comma, m.comma + 1]);
  const prev = obj.members![i - 1]?.comma;
  if (prev !== undefined) return cut([prev, prev + 1], [Math.max(a, prev + 1), end]);
  const before = text.slice(obj.start + 1, m.keyStart);
  const after = text.slice(end, obj.end - 1);
  const closing = eol + indentOf(text, obj.start);
  if (/^\r?\n[ \t]*$/.test(before) && after.startsWith(closing))
    return text.slice(0, obj.start + 1) + after.slice(closing.length) + text.slice(obj.end - 1);
  return cut([a, end]);
}
