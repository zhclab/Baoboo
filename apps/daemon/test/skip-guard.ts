// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

function literalEnd(src: string, i: number): number {
  const c = src[i]!;
  if (c === "/" && src[i + 1] === "/") {
    const n = src.indexOf("\n", i);
    return n < 0 ? src.length - 1 : n;
  }
  if (c === "/" && src[i + 1] === "*") {
    const n = src.indexOf("*/", i + 2);
    return n < 0 ? src.length - 1 : n + 1;
  }
  if (c === '"' || c === "'" || c === "`") {
    let k = i + 1;
    for (; k < src.length && src[k] !== c; k++) if (src[k] === "\\") k++;
    return k;
  }
  if (c === "/" && /(^|[(,=:[!&|?{};+\n])\s*$/.test(src.slice(Math.max(0, i - 40), i))) {
    let inClass = false;
    for (let k = i + 1; k < src.length; k++) {
      const d = src[k]!;
      if (d === "\\") k++;
      else if (d === "\n")
        return -1;
      else if (d === "[") inClass = true;
      else if (d === "]") inClass = false;
      else if (d === "/" && !inClass) return k;
    }
  }
  return -1;
}

export function closeParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const e = literalEnd(src, i);
    if (e >= 0) {
      i = e;
      continue;
    }
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

const PLATFORMS =
  /^\[\s*(["'](aix|darwin|freebsd|linux|openbsd|sunos|win32|android)["']\s*,?\s*)+\]$/;

export function isPlatformCall(expr: string): boolean {
  const e = expr.trim();
  const m = /^(onlyOn|notOn)\s*\(/.exec(e);
  if (!m) return false;
  const end = closeParen(e, m[0].length - 1);
  if (end !== e.length) return false;
  const inner = e.slice(m[0].length, end - 1);
  const comma = inner.indexOf("]");
  if (comma < 0) return false;
  const list = inner.slice(0, comma + 1).trim();
  const rest = inner.slice(comma + 1).trim();
  return (
    PLATFORMS.test(list) &&
    /^,\s*("(?:[^"\\\n]|\\.)+"|'(?:[^'\\\n]|\\.)+'|`[^`]+`)\s*,?$/.test(rest)
  );
}

export function skipProblems(src: string): Array<{ line: number; what: string }> {
  const out: Array<{ line: number; what: string }> = [];
  const lineOf = (i: number): number => src.slice(0, i).split("\n").length;
  const code = src.replace(/^[ \t]*\/\/.*$/gm, (l) => " ".repeat(l.length));

  const platformConsts = new Set<string>();
  for (const m of code.matchAll(/\bconst (\w+)\s*=\s*(!?)\s*(?=(onlyOn|notOn)\s*\()/g)) {
    const start = m.index + m[0].length;
    const end = closeParen(code, code.indexOf("(", start));
    if (end > 0 && /^\s*;/.test(code.slice(end)) && isPlatformCall(code.slice(start, end)))
      platformConsts.add(m[1]!);
  }

  for (const m of code.matchAll(
    /\b(it|test|describe|suite)\.(skip|todo)\b(?!If)|\bctx\.skip\(|\bcontext\.skip\(/g,
  ))
    out.push({ line: lineOf(m.index), what: m[0] });

  for (const m of code.matchAll(/\.(skipIf|runIf)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = closeParen(code, open);
    const arg =
      end > 0
        ? code
            .slice(open + 1, end - 1)
            .trim()
            .replace(/,$/, "")
            .trim()
        : "";
    const c = /^!\s*(\w+)$/.exec(arg);
    const ok = m[1] === "skipIf" && (isPlatformCall(arg) || (!!c && platformConsts.has(c[1]!)));
    if (!ok) out.push({ line: lineOf(m.index), what: `${m[1]}(${arg})` });
  }

  for (const m of code.matchAll(
    /^[ \t]*if\s*\(([^;\n]*(?:process\.platform|getuid|process\.env\.|existsSync|caseInsensitiveFs|which\()[^;\n]*)\)\s*return\s*;/gm,
  )) {
    const brace = enclosingBrace(code, m.index);
    const head = code.slice(Math.max(0, brace - 200), brace);
    if (brace >= 0 && /,\s*(async\s*)?\(\s*(\{[^}]*\}|\w+)?\s*\)\s*=>\s*$/.test(head))
      out.push({ line: lineOf(m.index), what: `early return: if (${m[1]!.trim()}) return;` });
  }
  return out;
}

function enclosingBrace(src: string, at: number): number {
  const stack: number[] = [];
  for (let i = 0; i < at; i++) {
    const e = literalEnd(src, i);
    if (e >= 0) {
      i = e;
      continue;
    }
    if (src[i] === "{") stack.push(i);
    else if (src[i] === "}") stack.pop();
  }
  return stack.at(-1) ?? -1;
}
