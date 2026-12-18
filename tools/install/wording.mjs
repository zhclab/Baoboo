// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const FORBIDDEN = [
  [
    "turn security off",
    /\b(turn|switch|shut|set)(s|ed|ing)?\b[\w\s'"-]{0,30}\boff\b|\boff\b[\w\s'"-]{0,20}\b(gatekeeper|security|protection)|\b(gatekeeper|security|protection)\b[\w\s'"-]{0,20}\boff\b/i,
  ],
  ["disable", /\bdisabl(e|es|ed|ing)\b|\bdeactivat(e|es|ed|ing)\b/i],
  [
    "stop macOS checking apps",
    /\bidentified developers\b|\btrust (every|all|any) (app|application|download)s?\b|\bstops? (asking|checking|warning)\b|\b(every|all) developers?\b|\bno matter who (made|makes|wrote|built)\b/i,
  ],
  [
    "allow apps from anywhere",
    /\banywhere\b|\bany\s+(developer|source)\b|\bunidentified developers?\b|\ballow (apps|applications)\b[\w\s]{0,20}\bdownloaded from\b|\b(last|third|bottom) (choice|option)\b/i,
  ],
  ["spctl", /\bspctl\b|master-?disable|global-?disable/i],
  [
    "xattr or removing the download flag",
    /\bxattr\b|\bquarantine\b|\bremov\w*\b[\w\s'"-]{0,40}\b(attribute|flag|warning)s?\b/i,
  ],
  [
    "sudo or an administrator password",
    /\bsudo\b|\badministrator password\b[\w\s,.'"-]{0,20}\benter\b/i,
  ],
  ["Gatekeeper settings", /\bgatekeeper\b/i],
];

export function asciiProblems(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (!(c === 9 || c === 10 || (c >= 32 && c < 127)))
      out.push(`non-ASCII U+${c.toString(16).toUpperCase().padStart(4, "0")} at ${i}`);
  }
  return out;
}

const NAMED = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  shy: "\u00ad",
  NoBreak: "\u2060",
  ZeroWidthSpace: "\u200b",
  zwj: "\u200d",
  zwnj: "\u200c",
};
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g;
const BLOCK =
  /^(p|div|section|li|ul|ol|h[1-6]|pre|br|tr|td|th|table|header|footer|article|blockquote|hr)$/i;

export function visibleText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?([A-Za-z][A-Za-z0-9]*)\b[^>]*>/g, (_, tag) => (BLOCK.test(tag) ? " " : ""))
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);?/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([A-Za-z][A-Za-z0-9]*);/g, (m, n) => NAMED[n] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

export function wordingProblems(text, { allow = [] } = {}) {
  let t = text;
  for (const a of allow) t = t.split(a).join(" ");
  const flat = t.replace(INVISIBLE, "").replace(/\s+/g, " ");
  const unresolved = [...t.matchAll(/&[A-Za-z#][A-Za-z0-9]*;?/g)].map(
    (m) => `unresolved character reference: "${m[0]}"`,
  );
  return [
    ...asciiProblems(text),
    ...unresolved,
    ...FORBIDDEN.flatMap(([what, re]) => {
      const m = re.exec(flat);
      return m ? [`${what}: "${m[0]}"`] : [];
    }),
  ];
}
