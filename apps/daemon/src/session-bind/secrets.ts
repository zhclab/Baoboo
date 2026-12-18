// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { BIP39_ENGLISH } from "./bip39-english.js";

export interface SecretScan {
  hit: boolean;
  kinds: string[];
}

const FORMATS: Array<{ kind: string; re: RegExp; possible?: (text: string) => boolean }> = [
  { kind: "private_key_block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/ },
  {
    kind: "pgp_or_cert_block",
    re: /-----BEGIN (?:PGP PRIVATE KEY BLOCK|OPENSSH PRIVATE KEY|ENCRYPTED PRIVATE KEY)-----/,
  },
  { kind: "private_key_block", re: /\bPuTTY-User-Key-File-\d+:/ },
  { kind: "aws_access_key", re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA)[A-Z0-9]{16}\b/ },
  { kind: "github_token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  {
    kind: "gitlab_token",
    re: /\b(?:gl(?:pat|dt|rt|ptt|ft|soat|cbt|imt|oas)-[A-Za-z0-9_-]{20,}|GR1348941[A-Za-z0-9_-]{20,})\b/,
  },
  {
    kind: "slack_token",
    re: /\bxox[abposre]-[A-Za-z0-9-]{10,}\b|\bxapp-\d-[A-Za-z0-9-]{20,}\b|\bhooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{16,}/,
  },
  {
    kind: "discord_token",
    re: /\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}\b|\bdiscord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{30,}/,
  },
  {
    kind: "azure_key",
    re: /\b(?:AccountKey|SharedAccessKey)=[A-Za-z0-9+/]{20,}={0,2}|[?&]sig=[A-Za-z0-9%+/]{20,}(?:%3D|=){0,2}|\b[A-Za-z0-9_~.-]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![A-Za-z0-9_~.-])/,
  },
  { kind: "google_oauth", re: /\bGOCSPX-[A-Za-z0-9_-]{24,}|\b1\/\/0[A-Za-z0-9_-]{30,}/ },
  {
    kind: "cookie_header",
    re: /\b(?:set-)?cookie\s*:\s*[^\s=;:"'`]+=[^\s;]{6,}(?:;\s*[^\s=;]+(?:=[^\s;]*)?)*/i,
  },
  {
    kind: "authorization_header",
    re: /\b(?:proxy-)?authorization\s*:\s*(?:basic|bearer|token|digest|negotiate|ntlm|apikey|sso-key|aws4-hmac-sha256)\s+[A-Za-z0-9._~+/=:,-]{8,}/i,
  },
  { kind: "stripe_key", re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b|\bwhsec_[A-Za-z0-9]{24,}\b/ },
  {
    kind: "anthropic_or_openai_key",
    re: /\bsk-(?:ant-|proj-|live-|svcacct-)?[A-Za-z0-9_-]{24,}\b/,
  },
  { kind: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: "google_oauth", re: /\bya29\.[0-9A-Za-z_-]{30,}\b/ },
  { kind: "npm_token", re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { kind: "sendgrid_key", re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/ },
  { kind: "twilio_key", re: /\b(?:SK|AC)[0-9a-f]{32}\b/ },
  { kind: "shopify_token", re: /\bshp(?:at|ca|pa|ss)_[0-9a-f]{32}\b/ },
  { kind: "telegram_bot_token", re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/ },
  { kind: "huggingface_token", re: /\bhf_[A-Za-z0-9]{30,}\b/ },
  { kind: "bearer_token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/ },
  { kind: "service_account_key", re: /"private_key(?:_id)?"\s*:\s*"/ },
  {
    kind: "pgpass_line",
    possible: (t) => t.indexOf(":") < t.lastIndexOf(":"),
    re: /^(?=[^:\s]*[A-Za-z.*])[A-Za-z0-9.*_-]+:(?:\d{1,5}|\*):[^\s:]+:[^\s:]+:\S{4,}$/m,
  },
  {
    kind: "password_hash",
    re: /\$(?:apr1|1|2[abxy]?|5|6|y|7|argon2(?:id|i|d)|scrypt|pbkdf2[-a-z0-9]*)\$[^\s:"'`]{8,}|\{S?SHA(?:256|512)?\}[A-Za-z0-9+/]{20,}={0,2}/,
  },
  {
    kind: "service_token",
    re: /\b(?:ntn_[A-Za-z0-9]{30,}|secret_[A-Za-z0-9]{43}\b|xai-[A-Za-z0-9]{40,}|pplx-[A-Za-z0-9]{40,}|gsk_[A-Za-z0-9]{40,}|hv[sbr]\.[A-Za-z0-9_-]{24,}|dapi[0-9a-f]{32}|lin_api_[A-Za-z0-9]{32,}|dop_v1_[a-f0-9]{64}|glsa_[A-Za-z0-9_]{32,}|pypi-AgE[A-Za-z0-9_-]{50,}|dp\.pt\.[A-Za-z0-9]{40,})/,
  },
  { kind: "private_key_block", re: /\bAGE-SECRET-KEY-1[0-9A-Z]{50,}/ },
  {
    kind: "service_token",
    possible: (t) => t.includes("-us") || t.includes("sntry") || t.includes(".atlasv1."),
    re: /\b[0-9a-f]{32}-us\d{1,2}\b|\bsntry[su]_[A-Za-z0-9_+/=-]{40,}|\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_-]{60,}/,
  },
];

const BIP39 = new Set(BIP39_ENGLISH.split(" "));
const SEED_MIN = 12;
const SEED_WORD = /[A-Za-z\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]{3,}/g;
const SEED_GAP_BAD = /[^\s,;|/_.\d:)-]|(?:^|\D)[):]/;
function seedRuns(t: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let runStart = -1;
  let runEnd = -1;
  let n = 0;
  let dotted: boolean | undefined;
  const close = (): void => {
    if (n >= SEED_MIN) out.push({ start: runStart, end: runEnd });
    n = 0;
    dotted = undefined;
  };
  for (const m of t.matchAll(SEED_WORD)) {
    const at = m.index ?? 0;
    const w = m[0].replace(ZERO_WIDTH, "").toLowerCase();
    if (!BIP39.has(w)) {
      close();
      continue;
    }
    const gap = n > 0 ? t.slice(runEnd, at) : "";
    if (n > 0 && SEED_GAP_BAD.test(gap)) close();
    else if (n > 0) {
      const dot = /\./.test(gap) && !/\d/.test(gap);
      if (dotted !== undefined && dot !== dotted) close();
      else dotted = dot;
    }
    if (n === 0) runStart = at;
    runEnd = at + m[0].length;
    n++;
  }
  close();
  return out;
}

const KEY_NAME =
  /(?:api[ _-]?key|apikey|secret|token|pass(?:w(?:or)?d|phrase|code|wd)?|pwd|pw(?![A-Za-z])|key|private|credentials?|auth(?:orization)?|bearer|cookie|session|sid(?![A-Za-z]))/i;
const KEY_NAME_JOINED =
  /(?:api[ _-]?key|apikey|secret|token|passw(?:or)?d|passwd|pwd|passphrase|private[_-]?key|credential|auth(?:orization)?|bearer|client[_-]?secret|access[_-]?key|session[_-]?id)/i;
const NAME_PADDING = 30;
const nameStarts = (name: RegExp): RegExp => new RegExp(`(?=${name.source})`, "gi");
const KEY_STARTS = nameStarts(KEY_NAME);
const JOINED_KEY_STARTS = nameStarts(KEY_NAME_JOINED);

function* namedAssignments(t: string, starts: RegExp, rule: RegExp): Generator<RegExpExecArray> {
  let pos = 0;
  for (const start of t.matchAll(starts)) {
    pos = Math.max(pos, start.index - NAME_PADDING);
    while (pos <= start.index) {
      rule.lastIndex = pos;
      const match = rule.exec(t);
      if (match) {
        pos = rule.lastIndex;
        yield match;
      } else pos++;
    }
  }
}

const assignedRe = (name: RegExp): RegExp =>
  new RegExp(
    `[A-Za-z0-9_.-]{0,${NAME_PADDING}}${name.source}[A-Za-z0-9_.-]{0,30}["'\`]?\\s*(?::=|[:=]|\\bis\\b|\\bwas\\b|->|=>)\\s*["'\`]?([^\\s"'\`,;]{6,})`,
    "iy",
  );
const ASSIGNED = assignedRe(KEY_NAME);
const ASSIGNED_JOINED = assignedRe(KEY_NAME_JOINED);
const QUOTED_NAME = /(?:pass|pwd|pw(?![A-Za-z]))/i;
const QUOTED_NAME_STARTS = nameStarts(QUOTED_NAME);
const QUOTED_PASSWORD = new RegExp(
  `[A-Za-z0-9_.-]{0,${NAME_PADDING}}${QUOTED_NAME.source}[A-Za-z0-9_.-]{0,30}["'\`]?\\s*(?::=|[:=]|\\bis\\b|\\bwas\\b)\\s*["'\`]([^"'\`\\n]{0,80}\\s[^"'\`\\n]{0,80})["'\`]`,
  "iy",
);
function quotedPasswordSecret(v: string): boolean {
  if (v.replace(/\s/g, "").length < 6) return false;
  return !v
    .split(/[\s.,!?]+/)
    .filter(Boolean)
    .every((p) => /^[A-Za-z][a-z]*$/.test(p));
}
const nearRe = (name: RegExp): RegExp =>
  new RegExp(`${name.source}[^A-Za-z0-9]{1,14}([A-Za-z0-9+/_=-]{20,})`, "gi");
const NEAR = nearRe(KEY_NAME);
const NEAR_JOINED = nearRe(KEY_NAME_JOINED);
const PASSWORD_IS =
  /\b(?:password|passwd|passphrase|passcode|pass|pwd|pw|pin|secret)\s+(?:is|was|=|:)\s*["'`]?([^\s"'`,;]{6,})/gi;
const PASSWORD_IS_JOINED =
  /\b(?:password|passwd|passphrase|pin|secret)\s+(?:is|was|=|:)\s*["'`]?([^\s"'`,;]{6,})/gi;
const ASSIGNMENT_SITE = /(?:->|=>|[:=]|\bis|\bwas)\s*(?:["'`][^"'`\n]|["'`]?[^\s"'`,;]{6})/i;

/* eslint-disable no-misleading-character-class */
const ZERO_WIDTH =
  /[\u00AD\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF]/g;

/* eslint-enable no-misleading-character-class */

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

function secretLike(v: string): boolean {
  if (v.length < 8) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(v)).length;
  return entropy(v) >= 2.5 && classes >= 2;
}

function decodeBase64(token: string): string | undefined {
  try {
    const clean = token.replace(/-/g, "+").replace(/_/g, "/");
    const out = Buffer.from(clean, "base64").toString("utf8");
    // eslint-disable-next-line no-control-regex
    return /^[\x09\x0a\x0d\x20-\x7e]{8,}$/.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}
function decodeHex(token: string): string | undefined {
  if (token.length % 2 !== 0) return undefined;
  const out = Buffer.from(token, "hex").toString("utf8");
  // eslint-disable-next-line no-control-regex
  return /^[\x09\x0a\x0d\x20-\x7e]{8,}$/.test(out) ? out : undefined;
}

export const LOOKALIKES: Record<string, string> = {
  а: "a",
  в: "b",
  е: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  ѕ: "s",
  і: "i",
  ј: "j",
  ԁ: "d",
  һ: "h",
  ԛ: "q",
  ԝ: "w",
  ɡ: "g",
  ү: "y",
  ӏ: "l",
  ꞩ: "s",
  А: "A",
  В: "B",
  Е: "E",
  К: "K",
  М: "M",
  Н: "H",
  О: "O",
  Р: "P",
  С: "C",
  Т: "T",
  У: "Y",
  Х: "X",
  Ѕ: "S",
  І: "I",
  Ј: "J",
  Ү: "Y",
  Ԛ: "Q",
  Ԝ: "W",
  Ӏ: "I",
  Ꞩ: "S",
  Α: "A",
  Β: "B",
  Ε: "E",
  Ζ: "Z",
  Η: "H",
  Ι: "I",
  Κ: "K",
  Μ: "M",
  Ν: "N",
  Ο: "O",
  Ρ: "P",
  Τ: "T",
  Υ: "Y",
  Χ: "X",
  α: "a",
  ο: "o",
  ρ: "p",
  ν: "v",
  ι: "i",
  κ: "k",
  τ: "t",
  υ: "u",
  χ: "x",
  ϲ: "c",
  ϳ: "j",
  օ: "o",
  ս: "u",
  ց: "g",
  ı: "i",
  ȷ: "j",
  ʏ: "y",
  ᴀ: "a",
  ʙ: "b",
  ᴄ: "c",
  ᴅ: "d",
  ᴇ: "e",
  ɢ: "g",
  ʜ: "h",
  ɪ: "i",
  ᴊ: "j",
  ᴋ: "k",
  ʟ: "l",
  ᴍ: "m",
  ɴ: "n",
  ᴏ: "o",
  ᴘ: "p",
  ʀ: "r",
  ꜱ: "s",
  ᴛ: "t",
  ᴜ: "u",
  ᴠ: "v",
  ᴡ: "w",
  ᴢ: "z",
  "\u13AA": "A",
  "\u13F4": "B",
  "\u13DF": "C",
  "\u13A0": "D",
  "\u13AC": "E",
  "\u13C0": "G",
  "\u13BB": "H",
  "\u13A5": "i",
  "\u13AB": "J",
  "\u13E6": "K",
  "\u13DE": "L",
  "\u13B7": "M",
  "\u13E2": "P",
  "\u13A1": "R",
  "\u13DA": "S",
  "\u13A2": "T",
  "\u13D9": "V",
  "\u13B3": "W",
  "\u13C3": "Z",
  "\u13A9": "y",
  "\uA4EE": "A",
  "\uA4D0": "B",
  "\uA4DA": "C",
  "\uA4D3": "D",
  "\uA4F0": "E",
  "\uA4DD": "F",
  "\uA4D6": "G",
  "\uA4E7": "H",
  "\uA4F2": "I",
  "\uA4D9": "J",
  "\uA4D7": "K",
  "\uA4E1": "L",
  "\uA4DF": "M",
  "\uA4E0": "N",
  "\uA4F3": "O",
  "\uA4D1": "P",
  "\uA4E3": "R",
  "\uA4E2": "S",
  "\uA4D4": "T",
  "\uA4F4": "U",
  "\uA4E6": "V",
  "\uA4EA": "W",
  "\uA4EB": "X",
  "\uA4EC": "Y",
  "\uA4DC": "Z",
  "\u2C80": "A",
  "\u2C81": "a",
  "\u2C82": "B",
  "\u2C8E": "H",
  "\u2C92": "I",
  "\u2C94": "K",
  "\u2C98": "M",
  "\u2C9A": "N",
  "\u2C9E": "O",
  "\u2C9F": "o",
  "\u2CA2": "P",
  "\u2CA3": "p",
  "\u2CA4": "C",
  "\u2CA5": "c",
  "\u2CA6": "T",
  "\u2CA8": "Y",
  "\u2CAC": "X",
  "\u2CAD": "x",
};
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "gu");
export function foldLookalikes(text: string): string {
  return text.replace(LOOKALIKE_RE, (c) => LOOKALIKES[c] ?? c);
}

const OCTAL_ESCAPE = /\\([0-3][0-7]{0,2}|[4-7][0-7]?)/g;
const OCTAL_ESCAPE_ECHO = /\\0([0-3][0-7]{0,2}|[4-7][0-7]?)/g;
const HAS_ESCAPE = /\\u|\\x|&#|\\[0-7]|%u/i;

function unescapeCodes(t: string, octal: RegExp = OCTAL_ESCAPE): string {
  const ch = (n: number): string => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");
  return t
    .replace(octal, (_, o: string) => ch(parseInt(o, 8)))
    .replace(/\\U([0-9a-fA-F]{8})/g, (_, h: string) => ch(parseInt(h, 16)))
    .replace(/%u([0-9a-f]{4})/gi, (_, h: string) => ch(parseInt(h, 16)))
    .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (_, h: string) => ch(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => ch(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h: string) => ch(parseInt(h, 16)))
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h: string) => ch(parseInt(h, 16)))
    .replace(/&#(\d{1,7});?/g, (_, d: string) => ch(parseInt(d, 10)));
}

const CODE = String.raw`(?:0x0*[0-9a-f]{1,2}|0b[01]{7,8}|[01]{8}|0*\d{2,3})`;
const CODE_SEP = /[\s,;:|/._+-]+/;
const CODE_RUN = new RegExp(String.raw`(?:\b${CODE}\b${CODE_SEP.source}){7,}\b${CODE}\b`, "gi");

function charCodeRuns(t: string): string[] {
  const out: string[] = [];
  const text = (codes: number[]): void => {
    if (codes.every((c) => c >= 32 && c <= 126)) out.push(Buffer.from(codes).toString("ascii"));
  };
  for (const m of t.matchAll(CODE_RUN)) {
    const parts = m[0].split(CODE_SEP).filter(Boolean);
    text(
      parts.map((c) =>
        /^0x/i.test(c)
          ? parseInt(c.slice(2), 16)
          : /^0b/i.test(c)
            ? parseInt(c.slice(2), 2)
            : /^[01]{8}$/.test(c)
              ? parseInt(c, 2)
              : parseInt(c, 10),
      ),
    );
    if (parts.every((c) => /^[0-7]+$/.test(c))) text(parts.map((c) => parseInt(c, 8)));
  }
  return out;
}

const LONG_MARK_RUN = /[\p{M}\uFF9E\uFF9F]{256,}/gu;
function normalizeMarks(t: string, form: "NFKC" | "NFKD"): string {
  const parts: string[] = [];
  let start = 0;
  for (const run of t.matchAll(LONG_MARK_RUN)) {
    for (const chunk of run[0].matchAll(/.{128}/gu)) {
      const end = run.index + chunk.index + chunk[0].length;
      parts.push(t.slice(start, end).normalize(form));
      start = end;
    }
  }
  parts.push(t.slice(start).normalize(form));
  return parts.join("");
}

const stripMarks = (t: string): string => normalizeMarks(t, "NFKD").replace(/\p{M}/gu, "");

function mixedScriptToken(w: string): boolean {
  let foreign = 0;
  let ascii = 0;
  for (const c of w) {
    if (/[A-Za-z0-9]/.test(c)) ascii++;
    else if (/\p{L}/u.test(c) && !/\p{Script=Latin}/u.test(c)) foreign++;
  }
  if (foreign === 0 || ascii < 16 || foreign * 4 > ascii) return false;
  return credentialShaped(w.replace(/[^\p{ASCII}]/gu, "x"));
}
const MIXED_WORD = /[\p{L}\p{N}_-]{20,}/gu;

function variantForms(
  text: string,
): Array<{ t: string; joined: boolean; formatsOnly: boolean; decoded: boolean }> {
  const out = new Set<string>();
  const decoded = new Set<string>();
  const backwards = new Set<string>();
  const joined = new Set<string>();
  const ascii = !/[^\p{ASCII}]/u.test(text);
  const base = ascii ? text : normalizeMarks(text, "NFKC");
  out.add(base);
  const noInvis = ascii ? base : foldLookalikes(stripMarks(base.replace(ZERO_WIDTH, "")));
  out.add(noInvis);
  const noSpaces = noInvis.replace(/\s+/g, "");
  for (const j of [noSpaces, noInvis.replace(/[\s.,\-_*|'"`/\\]+/g, "")]) {
    if (!out.has(j)) joined.add(j);
    out.add(j);
  }
  const dec = (d: string): void => {
    if (!out.has(d)) decoded.add(d);
    out.add(d);
  };
  if (noInvis.includes("%"))
    try {
      dec(decodeURIComponent(noInvis.replace(/%(?![0-9a-f]{2})/gi, "%25")));
    } catch {
    }
  if (HAS_ESCAPE.test(noInvis)) {
    dec(foldLookalikes(unescapeCodes(noInvis)));
    if (noInvis.includes("\\0")) dec(foldLookalikes(unescapeCodes(noInvis, OCTAL_ESCAPE_ECHO)));
  }
  if (/\d/.test(noInvis)) for (const c of charCodeRuns(noInvis)) dec(c);
  const rev = [...noInvis].reverse().join("");
  if (!out.has(rev)) backwards.add(rev);
  out.add(rev);
  for (const m of noInvis.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g))
    for (let k = 0; k < 4; k++) {
      const d = decodeBase64(m[0].slice(k));
      if (d) dec(d);
    }
  for (const m of noSpaces.matchAll(/[0-9a-fA-F]{32,}/g))
    for (const run of [m[0], m[0].slice(1), m[0].slice(0, -1), m[0].slice(1, -1)]) {
      const d = decodeHex(run);
      if (d) dec(d);
    }
  for (const bytes of noInvis
    .replace(/\b0x/gi, "")
    .matchAll(/(?:\b[0-9a-fA-F]{2}[\s:,-]){15,}[0-9a-fA-F]{2}\b/g)) {
    const d = decodeHex(bytes[0].replace(/[\s:,-]/g, ""));
    if (d) dec(d);
  }
  return [...out].map((t) => ({
    t,
    joined: joined.has(t),
    formatsOnly: backwards.has(t),
    decoded: decoded.has(t),
  }));
}

function plainWord(raw: string): boolean {
  const v = raw.replace(/^[-_.]+|(?<![-_.])[-_.]+$/g, "");
  if (/^[A-Za-z]+(?:[-_][A-Za-z]+)+$/.test(v)) return true;
  return v.length < 24 && /^[A-Za-z]{3,}(?:[-_ ][A-Za-z]{2,}){0,3}(?:[-_ ]?\d{1,6})?$/.test(v);
}
const PASSWORD_NAME = /pass|pwd|pw(?![A-Za-z])|\bpin\b/i;
const SECRET_WORD = /pass|pwd|secret|token|key|auth|cookie|session|credential|private/i;

function identWordish(id: string): boolean {
  if (id.length <= 2) return /^[A-Za-z_$][A-Za-z0-9_]?$|^\d+$/.test(id);
  const humps = id.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+|[_$]+/g) ?? [];
  if (humps.join("") !== id) return false;
  return humps.every((h, i) => {
    if (!/^[A-Za-z]$/.test(h)) return true;
    return /[A-Z]/.test(h) && /^\d/.test(humps[i + 1] ?? "");
  });
}
function codeLike(v: string, passwordName: boolean): boolean {
  const callee = /^([A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\(/.exec(v);
  if (callee && callee[1]!.split(/\??\./).every((p) => identWordish(p))) return true;
  if (/^\/[\^[(]/.test(v) && v.indexOf("/", 2) > 0) return true;
  const parts = v.split(/[^A-Za-z0-9_]+/).filter(Boolean);
  if (parts.length === 0 || !parts.every((p) => identWordish(p))) return false;
  if (/[()[\]{}<>|]|\$\{|=>|\?\./.test(v)) return true;
  const w = v.replace(/^(?:=+>?|\+\+|--|!+|\?\?|&&|\|\|)/, "");
  if (w !== v && w.length > 0 && /^[A-Za-z_$]/.test(w)) return true;
  if (/^[a-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v)) return true;
  if (!passwordName) {
    if (/^[\d_.,]+$/.test(v)) return true;
    const plain = parts.every((p) => /^[A-Za-z_]+$|^\d+$/.test(p));
    if (parts.length >= 2 && plain && /\//.test(v)) return true;
    if (parts.length >= 2 && plain && /[.:+*~]/.test(v) && /^[a-z_$]/.test(v)) return true;
  }
  return parts.length === 1 && /^[a-z]+(?:[A-Z][a-z]+)+$/.test(v) && SECRET_WORD.test(v);
}

const BENIGN_KEY =
  /(?:public|pub|primary|foreign|sort|cache|storage|lock|map|object|idempotency|row|translation|i18n)[_ -]?keys?|keys?[_ -]?(?:ids?|names?|paths?|files?|types?|board|chain|words?|frames?|stroke|down|up|press|code|count|len|length|set|values?|of)(?![a-z])|keyof|keyed|monkey|turkey|hockey|whiskey|donkey/gi;
function secretName(name: string, names: RegExp): boolean {
  return names.test(name.replace(BENIGN_KEY, " "));
}

function assignedValueSecret(raw: string, all: string): boolean {
  let v = raw.replace(/(?<![.!?:*])[.!?:*]+$/, "");
  if (!/[{[]/.test(v)) v = v.replace(/(?<![}\]])[}\]]+$/, "");
  if (/^\[(?:hidden|line)\b/.test(v)) return false;
  const name = all.slice(0, Math.max(0, all.lastIndexOf(raw)));
  if (
    !secretName(name, KEY_NAME) &&
    !/\b(?:password|passwd|passphrase|passcode|pass|pwd|pw|pin|secret)\b/i.test(name)
  )
    return false;
  const pwName = PASSWORD_NAME.test(name);
  const keyName = /key/i.test(name.replace(BENIGN_KEY, " "));
  if (plainWord(v) && !(pwName || /bearer/i.test(name)) && !(keyName && /\d/.test(v))) return false;
  if (codeLike(v, pwName)) return false;
  if (secretLike(v)) return true;
  return pwName && v.length >= 6 && !/^[a-z]+$|^[A-Z]+$|^\d+$/.test(v) && entropy(v) >= 2.5;
}

const LONG_ASSIGNED = new RegExp(
  `[A-Za-z0-9_.-]{0,${NAME_PADDING}}${KEY_NAME.source}[A-Za-z0-9_.-]{0,30}["'\`]?\\s*[:=]\\s*["'\`]?([A-Za-z0-9/+_=.]{12,})`,
  "iy",
);
function* longAssignments(t: string): Generator<RegExpMatchArray> {
  for (const m of namedAssignments(t, KEY_STARTS, LONG_ASSIGNED))
    if (!/[.(<-]/.test(t[m.index + m[0].length] ?? "")) yield m;
}
function longValueSecret(v: string, all: string): boolean {
  const head = all
    .slice(0, -v.length)
    .trimEnd()
    .replace(/["'`]$/, "")
    .trimEnd();
  const name = head
    .slice(0, -1)
    .trimEnd()
    .replace(/["'`]$/, "");
  const colon = head.endsWith(":");
  if (!secretName(name, KEY_NAME)) return false;
  if (/^\d{12,}$/.test(v)) return true;
  if (codeLike(v, PASSWORD_NAME.test(name))) return false;
  if (/^[A-Z]+(?:_[A-Z]+)+$/.test(v)) return false;
  if (/^_*[a-z]+(?:_[a-z]+)+$/.test(v)) return false;
  if (/^[a-z]+$/.test(v) && v.length < 20) return false;
  if (/^_*[a-z]+(?:[A-Z][a-z]+)+$/.test(v)) return false;
  if (colon && /^[A-Z][a-z]+(?:[A-Z][a-z]+)+$/.test(v)) return false;
  const codeName = /_/.test(name) || /^[^a-z]*[A-Z][^a-z]*$/.test(name.trim());
  return /\d/.test(v) || v.length >= 20 || codeName;
}

function credentialShaped(v: string): boolean {
  if (v.length < 20 || !/\d/.test(v) || !/[A-Za-z]/.test(v)) return false;
  if (/^[A-Za-z]+(?:[-_][A-Za-z]+)+$/.test(v)) return false;
  if (
    v
      .split(/[/_.+=-]+/)
      .filter(Boolean)
      .every((p) => identWordish(p))
  )
    return false;
  return entropy(v) >= 3.5;
}

export function* jwtSpans(t: string): Generator<{ start: number; end: number }> {
  if (!t.includes(".eyJ")) return;
  let first: RegExpExecArray | undefined;
  let second: RegExpExecArray | undefined;
  let usedThrough = 0;
  for (const third of t.matchAll(/[A-Za-z0-9_-]+/g)) {
    if (
      first &&
      second &&
      first.index + first[0].length + 1 === second.index &&
      t[second.index - 1] === "." &&
      second.index + second[0].length + 1 === third.index &&
      t[third.index - 1] === "." &&
      second[0].startsWith("eyJ") &&
      second[0].length >= 11
    ) {
      const end = third.index + third[0].replace(/(?<!-)-+$/, "").length;
      if (end >= third.index + 8) {
        for (const prefix of first[0].matchAll(/\beyJ/g)) {
          if (prefix.index + 11 > first[0].length) break;
          const start = first.index + prefix.index;
          if (start < usedThrough) continue;
          yield { start, end };
          usedThrough = end;
          break;
        }
      }
    }
    first = second;
    second = third;
  }
}

export function* urlCredentialSpans(t: string): Generator<{ start: number; end: number }> {
  if (!t.includes("://")) return;
  const suffix = /:\/\/[^\s/:@]*:[^\s/@]{3,}@[^\s]+/y;
  let usedThrough = 0;
  for (const m of t.matchAll(/[a-z0-9+.-]+/gi)) {
    if (m.index < usedThrough) continue;
    const end = m.index + m[0].length;
    suffix.lastIndex = end;
    if (!suffix.test(t)) continue;
    usedThrough = suffix.lastIndex;
    yield { start: Math.max(m.index, end - 32), end: usedThrough };
  }
}

function scanOne(t: string, kinds: Set<string>, joined: boolean, formatsOnly = false): void {
  for (const f of FORMATS) if ((!f.possible || f.possible(t)) && f.re.test(t)) kinds.add(f.kind);
  if (!kinds.has("jwt") && !jwtSpans(t).next().done) kinds.add("jwt");
  if (!kinds.has("url_credentials") && !urlCredentialSpans(t).next().done)
    kinds.add("url_credentials");
  if (/[^\p{ASCII}]/u.test(t))
    for (const m of t.matchAll(MIXED_WORD))
      if (mixedScriptToken(m[0])) kinds.add("disguised_token");
  if (formatsOnly) return;
  if (
    (KEY_NAME.test(t) || /\bpin\b/i.test(t)) &&
    /[:=]|->|\b(?:is|was)\b/i.test(t) &&
    ASSIGNMENT_SITE.test(t)
  ) {
    for (const m of assignments(t, joined))
      if (assignedValueSecret(m[1] ?? "", m[0])) kinds.add("assigned_secret");
    for (const m of t.matchAll(joined ? PASSWORD_IS_JOINED : PASSWORD_IS))
      if (assignedValueSecret(m[1] ?? "", m[0])) kinds.add("stated_secret");
    if (!joined) {
      for (const m of namedAssignments(t, QUOTED_NAME_STARTS, QUOTED_PASSWORD))
        if (quotedPasswordSecret(m[1] ?? "")) kinds.add("assigned_secret");
      for (const m of longAssignments(t))
        if (longValueSecret(m[1] ?? "", m[0])) kinds.add("assigned_secret");
    }
  }
  for (const m of t.matchAll(joined ? NEAR_JOINED : NEAR)) {
    if (credentialShaped(m[1]!) && secretName(m[0], KEY_NAME))
      kinds.add("keyword_near_high_entropy");
  }
  if (!joined && seedRuns(t).length > 0) kinds.add("seed_phrase");
}

function assignments(t: string, joined: boolean): Generator<RegExpExecArray> {
  return joined
    ? namedAssignments(t, JOINED_KEY_STARTS, ASSIGNED_JOINED)
    : namedAssignments(t, KEY_STARTS, ASSIGNED);
}

const DECODE_BUDGET_FACTOR = 64;
const DECODE_BUDGET_FLOOR = 65_536;

export function scanSecrets(text: string, countWork?: (characters: number) => void): SecretScan {
  const kinds = new Set<string>();
  const src = String(text ?? "");
  const seen = new Set<string>();
  let budget = DECODE_BUDGET_FACTOR * src.length + DECODE_BUDGET_FLOOR;
  function charge(size: number): boolean {
    countWork?.(size);
    budget -= size;
    if (budget >= 0) return true;
    kinds.add("encoded_too_deep");
    return false;
  }
  const scan = (t: string, joined: boolean, formatsOnly: boolean): boolean => {
    const key = `${joined ? 1 : 0}${formatsOnly ? 1 : 0}${t}`;
    if (seen.has(key)) return false;
    if (!charge(t.length)) return false;
    seen.add(key);
    scanOne(t, kinds, joined, formatsOnly);
    return true;
  };
  const queue: Array<{ t: string; joined: boolean; formatsOnly: boolean; depth: number }> = [
    { t: src, joined: false, formatsOnly: false, depth: 0 },
  ];
  for (let next = 0; next < queue.length; next++) {
    const cur = queue[next]!;
    if (!charge(cur.t.length)) break;
    for (const v of variantForms(cur.t)) {
      const j = cur.joined || v.joined;
      const fo = cur.formatsOnly || v.formatsOnly;
      const fresh = scan(v.t, j, fo);
      if (budget < 0) break;
      if (!fresh) continue;
      if (v.t !== cur.t && (cur.depth === 0 || v.decoded))
        queue.push({ t: v.t, joined: j, formatsOnly: fo, depth: cur.depth + 1 });
    }
  }
  return { hit: kinds.size > 0, kinds: [...kinds] };
}

export interface SecretSpan {
  start: number;
  end: number;
  kind: string;
}

export function secretSpans(text: string, joined = false): SecretSpan[] {
  const out: SecretSpan[] = [];
  const t = String(text ?? "");
  for (const f of FORMATS) {
    if (f.possible && !f.possible(t)) continue;
    const re = new RegExp(f.re.source, f.re.flags.includes("g") ? f.re.flags : `${f.re.flags}g`);
    let blockEndAt = -1;
    let blockEnd = t.length;
    for (const m of t.matchAll(re)) {
      const start = m.index ?? 0;
      if (
        (f.kind === "private_key_block" || f.kind === "pgp_or_cert_block") &&
        m[0].startsWith("-----")
      ) {
        if (blockEndAt < start + m[0].length) {
          const endAt = t.indexOf("-----END", start + m[0].length);
          blockEndAt = endAt < 0 ? t.length : endAt;
          const close = endAt < 0 ? -1 : t.indexOf("-----", endAt + 8);
          blockEnd = close < 0 ? t.length : close + 5;
        }
        out.push({ start, end: blockEnd, kind: f.kind });
      } else if (f.kind === "service_account_key") {
        const q = t.indexOf('"', start + m[0].length);
        out.push({ start, end: q < 0 ? t.length : q + 1, kind: f.kind });
      } else out.push({ start, end: start + m[0].length, kind: f.kind });
    }
  }
  for (const span of jwtSpans(t)) out.push({ ...span, kind: "jwt" });
  for (const span of urlCredentialSpans(t)) out.push({ ...span, kind: "url_credentials" });
  for (const m of t.matchAll(MIXED_WORD))
    if (mixedScriptToken(m[0]))
      out.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, kind: "disguised_token" });
  const value = (
    matches: Iterable<RegExpMatchArray>,
    kind: string,
    keep: (v: string, all: string) => boolean,
  ): void => {
    for (const m of matches) {
      const v = m[1] ?? "";
      if (!v || !keep(v, m[0])) continue;
      const at = (m.index ?? 0) + m[0].lastIndexOf(v);
      out.push({ start: at, end: at + v.length, kind });
    }
  };
  value(assignments(t, joined), "assigned_secret", assignedValueSecret);
  value(
    t.matchAll(joined ? PASSWORD_IS_JOINED : PASSWORD_IS),
    "stated_secret",
    assignedValueSecret,
  );
  if (!joined)
    value(namedAssignments(t, QUOTED_NAME_STARTS, QUOTED_PASSWORD), "assigned_secret", (v) =>
      quotedPasswordSecret(v),
    );
  if (!joined) value(longAssignments(t), "assigned_secret", longValueSecret);
  if (!joined) for (const r of seedRuns(t)) out.push({ ...r, kind: "seed_phrase" });
  value(
    t.matchAll(joined ? NEAR_JOINED : NEAR),
    "keyword_near_high_entropy",
    (v, all) => credentialShaped(v) && secretName(all, KEY_NAME),
  );
  return out.sort((a, b) => a.start - b.start);
}
