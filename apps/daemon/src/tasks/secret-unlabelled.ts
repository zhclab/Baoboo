// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  foldLookalikes,
  scanSecrets,
  type SecretScan,
  type SecretSpan,
} from "../session-bind/secrets.js";
import { ownSecretSpans } from "../core/own-secrets.js";

export const BARE_TOKEN_MIN = 24;
const BARE_ENTROPY_MIN = 4;

function entropy(s: string): number {
  const f = new Map<string, number>();
  for (const c of s) f.set(c, (f.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of f.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

const FORMATS: Array<{ kind: string; re: RegExp }> = [
  { kind: "pypi_token", re: /\bpypi-AgE[A-Za-z0-9_-]{50,}/g },
  { kind: "digitalocean_token", re: /\bdo[opr]_v1_[a-f0-9]{64}\b/g },
  { kind: "linear_key", re: /\blin_(?:api|oauth)_[A-Za-z0-9]{32,}\b/g },
  { kind: "supabase_token", re: /\bsbp_[a-f0-9]{40}\b/g },
  { kind: "doppler_token", re: /\bdp\.(?:pt|st|sa|ct|scim)\.[A-Za-z0-9]{40,}\b/g },
  { kind: "postman_key", re: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}\b/g },
  { kind: "mailgun_key", re: /\bkey-[0-9a-f]{32}\b/g },
  { kind: "databricks_token", re: /\bdapi[a-f0-9]{32}(?:-\d)?\b/g },
  { kind: "vault_token", re: /\bs\.[A-Za-z0-9]{24}\b/g },
  { kind: "new_relic_key", re: /\bNRAK-[A-Z0-9]{27}\b/g },
  { kind: "grafana_token", re: /\bgl(?:c|sa)_[A-Za-z0-9_+/=-]{32,}/g },
];

const STRONG_NAME = String.raw`(?:pass(?:w(?:or)?d|phrase|code)|pwd|\bpin\b|secret(?:[ _-]?key)?|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|credentials?)`;
const STATED = new RegExp(
  String.raw`(${STRONG_NAME})(?:(?![.!?](?:\s|$))[^\n]){0,60}?(?:\bis\b|\bwas\b|\breads\b|\bsays\b|:|=|\bto\b)\s*[*_"'\`“‘(]*([^\s"'\`,;*“”‘’()]{4,80})`,
  "gi",
);
const PASSWORD_NAME = /^(?:pass(?:w(?:or)?d|phrase|code)|pwd|pin|secret)$/i;
const NUMERIC_NAME = /^(?:pass(?:w(?:or)?d|code)|pwd|pin)$/i;
const WORD_ENDING =
  /(?:tion|sion|ment|ness|able|ible|ally|ical|ings?|ated?|ized?|ised?|ity|ies|ful|less|ous|ive|ance|ence|ship|ward|wise)$/;
function statedAfterPassword(name: string, raw: string): boolean {
  const v = trimValue(raw);
  if (/^\[(?:hidden|line)\b/.test(v)) return false;
  if (NUMERIC_NAME.test(name) && /^\d{4,12}$/.test(v)) return true;
  if (v.length < 6) return false;
  if (PATHISH.test(v) || VERSION.test(v) || /^https?:/i.test(v) || codeShaped(v)) return false;
  if (/^[A-Z][A-Z0-9_]*_[A-Z0-9_]+$/.test(v)) return false;
  if (PASSWORD_NAME.test(name)) {
    if (/^[A-Za-z]+\d{1,6}[!@#$%^&*]?$/.test(v) && /[a-z]/.test(v)) return true;
    if (/^[a-z]{16,40}$/.test(v) && !WORD_ENDING.test(v)) return true;
  }
  if (/^[A-Za-z]+(?:-[A-Za-z]+){2,}$/.test(v)) return true;
  return scanSecrets(`${name}: ${v}`).hit;
}

function trimValue(v: string): string {
  return v.replace(/[.!?:*_)\]}>]+$/, "");
}

const PATHISH = /[/\\]|^~|^\.|\.(?:[a-z]{1,5})$/;
const VERSION = /^v?\d+(?:[.-]\d+)*(?:-[a-z]+(?:\.\d+)?)?$/i;

function identWordish(id: string): boolean {
  if (id.length <= 2) return /^[A-Za-z_$][A-Za-z0-9_]?$|^\d+$/.test(id);
  const humps = id.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+|[_$]+/g) ?? [];
  if (humps.join("") !== id) return false;
  return humps.every(
    (h, i) => !/^[A-Za-z]$/.test(h) || (/[A-Z]/.test(h) && /^\d/.test(humps[i + 1] ?? "")),
  );
}
function codeShaped(v: string): boolean {
  if (/[<>{}[\]()$]|\?\.|!\.|^[:!#^]|\.\.\./.test(v)) return true;
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v) && v.split(".").every(identWordish);
}

function madeUp(raw: string): boolean {
  const v = trimValue(raw);
  if (v.length < 6) return false;
  if (/^\[(?:hidden|line)\b/.test(v)) return false;
  if (PATHISH.test(v) || VERSION.test(v) || /^https?:/i.test(v)) return false;
  if (!/[A-Za-z]/.test(v)) return false;
  if (!/^[\x21-\x7e]+$/.test(v) || codeShaped(v)) return false;
  if (/^\d{4}-\d\d-\d\d(?:T[\d:.]+Z?)?$/.test(v)) return false;
  if (!/\d|[^A-Za-z0-9_.-]/.test(v)) return false;
  if (/^[A-Z][A-Z0-9_]*_[A-Z0-9_]+$/.test(v)) return false;
  if (/^[A-Za-z]+(?:[-_][A-Za-z]+)*[-_]?\d{0,6}$/.test(v)) return false;
  if (/^\d+(?:[a-z]{1,3}|%)$/i.test(v)) return false;
  return true;
}

const WORD_TOKEN =
  /(?<![\w@#$%^&*!./\\:+=~-])[A-Za-z0-9!@#$%^&*_.+=~-]{7,40}(?![\w@#$%^&*!/\\:+=~-])/g;
function randomMix(seg: string): boolean {
  if (!/^[A-Za-z0-9]{4,}$/.test(seg) || !/\d/.test(seg) || !/[A-Za-z]/.test(seg)) return false;
  const changes = (seg.match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g) ?? []).length;
  if (changes < 3) return false;
  if (/^[0-9a-f]{7,}$/i.test(seg)) return false;
  if (!/[a-z]/.test(seg)) return false;
  return true;
}
function leet(seg: string): boolean {
  if (seg.length < 6 || !/^[A-Za-z]/.test(seg) || /^[0-9a-f]+$/i.test(seg)) return false;
  if ((seg.match(/[A-Za-z]\d(?=[A-Za-z])/g) ?? []).length < 2) return false;
  if ((seg.match(/[A-Z]/g) ?? []).length > 1 || (seg.match(/\d/g) ?? []).length * 2 > seg.length)
    return false;
  const lower = (seg.match(/[a-z]/g) ?? []).length;
  return lower >= 3 && lower >= (seg.match(/[A-Z]/g) ?? []).length;
}
function symbolMix(t: string): boolean {
  if (t.length < 8 || !/^[A-Za-z0-9].*[!@#$%^&*]/.test(t) || /[-_.=+~]/.test(t)) return false;
  return [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(t)).length === 3;
}
function passwordShaped(t: string): boolean {
  if (/^[0-9a-f-]+$/i.test(t)) return false;
  const segs = t.split(/[_.+=~-]+/).filter(Boolean);
  if (symbolMix(t)) return true;
  if (codeShaped(t)) return false;
  const hasWord = segs.some((s) => /^[A-Za-z]{3,}\d{0,2}$/.test(s) || leet(s));
  if (segs.length >= 2 && hasWord && segs.some(randomMix)) return true;
  return segs.some(leet);
}

const BARE = /(?<![A-Za-z0-9+/=_.~-])[A-Za-z0-9+/=_.~-]{24,}(?![A-Za-z0-9+/=_.~-])/g;
function machineMade(t: string, before: string): boolean {
  if (t.length < BARE_TOKEN_MIN) return false;
  if (/(?:sha(?:1|256|384|512)|integrity)[-:=\s"']*$/i.test(before)) return false;
  if (/^[0-9a-f-]+$/i.test(t)) return false;
  if (PATHISH.test(t) || /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){2,}$/.test(t))
    return false;
  if (
    /[/\\]/.test(t) &&
    t.split("/").every((p) => /^[A-Za-z0-9_.-]*$/.test(p) && !/\d.*[A-Za-z].*\d/.test(p))
  )
    return false;
  const parts = t.split(/[/_.+=~-]+/).filter(Boolean);
  if (parts.every(identWordish)) return false;
  const upper = /[A-Z]/.test(t);
  const lower = /[a-z]/.test(t);
  const digit = /\d/.test(t);
  if (!digit || !(upper || lower)) return false;
  if (!(upper && lower) && t.length < 32) return false;
  return entropy(t) >= BARE_ENTROPY_MIN;
}

const SPELLED =
  /(?<![A-Za-z0-9])(?:[A-Za-z0-9!@#$%^&*][\s\-_.,·|/']{1,3}){5,}[A-Za-z0-9!@#$%^&*](?![A-Za-z0-9])/g;
function spelledSecret(run: string, joined: string): boolean {
  const seps = (run.match(/[\s\-_.,·|/']+/g) ?? []).map((x) => x.replace(/(.)\1+/g, "$1"));
  if (new Set(seps).size !== 1 && /,\s/.test(run)) return false;
  if (joined.length < 6 || !/[A-Za-z]/.test(joined) || !/\d|[!@#$%^&*]/.test(joined)) return false;
  if (/^\d+[A-Za-z]?$|^[A-Za-z]\d+$/.test(joined)) return false;
  return true;
}

const SPELLED_AFTER_NAME = new RegExp(
  String.raw`${STRONG_NAME}[^\n]{0,20}?(?:\bis\b|\bwas\b|:|=)\s*[*_"'\`]*$`,
  "i",
);
function spelledLetters(run: string, joined: string): boolean {
  const seps = (run.match(/[\s\-_.,·|/']+/g) ?? []).map((x) => x.replace(/(.)\1+/g, "$1"));
  return new Set(seps).size === 1 && joined.length >= 6 && /^[A-Za-z0-9!@#$%^&*]+$/.test(joined);
}

export function unlabelledSpans(text: string): SecretSpan[] {
  const t = String(text ?? "");
  const out: SecretSpan[] = [];
  for (const f of FORMATS)
    for (const m of t.matchAll(f.re))
      out.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, kind: f.kind });
  for (const m of t.matchAll(STATED)) {
    const raw = m[2] ?? "";
    const v = trimValue(raw);
    if (!madeUp(v) && !statedAfterPassword(m[1] ?? "", raw)) continue;
    const at = (m.index ?? 0) + m[0].lastIndexOf(raw);
    out.push({ start: at, end: at + v.length, kind: "stated_secret" });
  }
  for (const m of t.matchAll(WORD_TOKEN)) {
    const v = trimValue(m[0]);
    if (!passwordShaped(v) || PATHISH.test(v) || VERSION.test(v)) continue;
    out.push({ start: m.index ?? 0, end: (m.index ?? 0) + v.length, kind: "password_shaped" });
  }
  for (const m of t.matchAll(BARE)) {
    const v = trimValue(m[0]);
    if (!machineMade(v, t.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0))) continue;
    out.push({ start: m.index ?? 0, end: (m.index ?? 0) + v.length, kind: "bare_token" });
  }
  for (const m of t.matchAll(SPELLED)) {
    const joined = m[0].replace(/[\s\-_.,·|/']+/g, "");
    const named = SPELLED_AFTER_NAME.test(t.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0));
    if (!spelledSecret(m[0], joined) && !(named && spelledLetters(m[0], joined))) continue;
    out.push({
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
      kind: "spelled_out_secret",
    });
  }
  out.push(...ownSecretSpans(t));
  return out.sort((a, b) => a.start - b.start);
}

export function readerText(text: string): string {
  return String(text ?? "")
    .replace(/[\u200b-\u200f\u2060-\u2064\ufeff\u00ad\u180e]/g, "")
    .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, " ");
}

export function scanForOthers(text: string): SecretScan {
  const shown = readerText(text);
  if (shown !== String(text ?? "")) {
    const a = scanForOthers(shown);
    if (a.hit) return a;
  }
  const s = scanSecrets(text);
  const u = [
    ...unlabelledSpans(foldLookalikes(String(text ?? ""))),
    ...ownSecretSpans(String(text ?? "")),
  ];
  if (u.length === 0) return s;
  return { hit: true, kinds: [...new Set([...s.kinds, ...u.map((x) => x.kind)])] };
}
