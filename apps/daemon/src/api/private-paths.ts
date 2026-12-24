// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  HOME_PATH_MARKER,
  accountHome,
  accountUserName,
  hostContext,
  userHome,
} from "../core/host-paths.js";

const HOME_WORDS = "[owner's home]";
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const escapedPath = (path: string): string =>
  Array.from(path, (c) => {
    const percent = Buffer.from(c, "utf8")
      .toString("hex")
      .replace(/../g, (byte) => "%" + byte.replace(/[a-f]/g, (h) => `[${h}${h.toUpperCase()}]`));
    return `(?:${esc(c)}|${percent})`;
  }).join("");
const START = "(?<=^|[\\s\"'`(\\[<=,;:>])";
const END = "(?=$|[\\\\/\\s\"'`)\\]>:,;?#]|\\.(?:$|\\s)|%2[fF]|%5[cC])";
const URL_TOKEN = /(?:[a-z][a-z\d+.-]*:)?\/\/[^\s"\x60<>]+/gi;
const LOCAL_FILE = /^file:\/\/(?:localhost)?(?=\/|\\|%2f|%5c)/i;

const CLOSER = new Map([
  ["'", "'"],
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
function escapedAt(text: string, index: number): boolean {
  let before = index;
  while (before > 0 && text[before - 1] === "\\") before--;
  return (index - before) % 2 !== 0;
}

function markdownLinkDestination(text: string, start: number): boolean {
  const labelEnd = start - 2;
  if (labelEnd < 0 || text[labelEnd] !== "]" || escapedAt(text, labelEnd)) return false;
  let nested = 0;
  for (let at = labelEnd - 1; at >= 0; at--) {
    const c = text[at];
    if (c === "\n" || c === "\r") return false;
    if ((c !== "[" && c !== "]") || escapedAt(text, at)) continue;
    if (c === "]") nested++;
    else if (nested === 0) return true;
    else nested--;
  }
  return false;
}

function urlEnd(text: string, start: number, end: number): number {
  const opener = text[start - 1] ?? "";
  const closer = CLOSER.get(opener);
  if (!closer) return end;
  const markdown = opener === "(" && markdownLinkDestination(text, start);
  const afterCloser =
    opener === "'"
      ? /(?:$|\s|[,;][\s"'\x60]|[.?!](?:$|\s))/y
      : /(?:$|[\s"'\x60<>()[\]{}]|[,;:.!?]+(?:$|[\s"'\x60<>()[\]{}]))/y;
  let nested = 0;
  for (let at = start; at < end; at++) {
    if (markdown && (text[at] === opener || text[at] === closer) && escapedAt(text, at)) continue;
    if (opener !== closer && text[at] === opener) nested++;
    if (text[at] !== closer) continue;
    if (nested > 0) {
      nested--;
      continue;
    }
    if (markdown) return at + 1;
    afterCloser.lastIndex = at + 1;
    if (afterCloser.test(text)) return at;
  }
  return end;
}

function roots(): { homes: string[]; platform: NodeJS.Platform } {
  const ctx = hostContext();
  const homes = new Set<string>();
  const add = (h: string | undefined): void => {
    const t = h?.replace(/[\\/]+$/, "");
    if (t && t.length > 3) homes.add(t);
  };
  add(userHome(ctx));
  add(accountHome(ctx));
  const names = new Set<string>();
  const n = accountUserName();
  if (n) names.add(n);
  for (const h of [...homes]) {
    const base = h.split(/[\\/]/).pop();
    if (base) names.add(base);
  }
  for (const name of names)
    for (const prefix of ["/Users/", "/home/", "C:\\Users\\", "C:/Users/"]) add(prefix + name);
  return { homes: [...homes], platform: ctx.platform };
}

export function hidePrivatePaths(text: string): string {
  const { homes, platform } = roots();
  const flags = platform === "darwin" || platform === "win32" ? "gi" : "g";
  const variants = new Set<string>();
  for (const h of homes.sort((a, b) => b.length - a.length)) {
    const fwd = h.replace(/\\/g, "/");
    variants.add(h);
    variants.add(fwd);
    variants.add(h.replace(/\//g, "\\"));
    const m = /^(?:\/Users|\/home)\/([^/]+)$/.exec(fwd);
    if (m) variants.add(HOME_PATH_MARKER + m[1]!);
  }
  const home = Array.from(variants, escapedPath).join("|");
  const inText = home ? new RegExp(START + `(?:${home})` + END, flags) : null;
  const inFile = home ? new RegExp(`^(?:${home})` + END, flags.replace("g", "")) : null;
  const user = accountUserName();
  const login =
    user && user.length >= 3
      ? new RegExp(`(?<![A-Za-z0-9_./\\\\-])${esc(user)}(?![A-Za-z0-9_])`, "gi")
      : null;
  const prose = (part: string): string => {
    if (inText) part = part.replace(inText, HOME_WORDS);
    return login ? part.replace(login, "the owner") : part;
  };
  const url = (part: string): string => {
    const prefix = LOCAL_FILE.exec(part)?.[0];
    if (!prefix || !inFile) return part;
    const path = part.slice(prefix.length);
    if (inFile.test(path)) return prefix + path.replace(inFile, HOME_WORDS);
    if (path.startsWith("/")) return prefix + "/" + path.slice(1).replace(inFile, HOME_WORDS);
    return part;
  };
  const tokens = new RegExp(URL_TOKEN);
  let result = "";
  let cursor = 0;
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const end = urlEnd(text, match.index, tokens.lastIndex);
    result += prose(text.slice(cursor, match.index)) + url(text.slice(match.index, end));
    cursor = end;
    tokens.lastIndex = end;
  }
  return result + prose(text.slice(cursor));
}
