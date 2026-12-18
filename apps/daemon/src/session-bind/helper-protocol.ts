// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { DescribeRepinRequestSchema, RepinRequestSchema } from "./helper-protocol-repin.js";

const Str = z.string();
const NonEmpty = z.string().min(1);
const Version = z.literal(2);
const Timeout = z.number().int().min(1).max(600);

export const HelperHintsSchema = z.strictObject({
  ai_name: Str.optional(),
  owner_name: Str.optional(),
  owner_baoboo_id: Str.optional(),
  kinds: z.record(Str, z.enum(["ai", "own_ai"])).optional(),
  chats: z.record(Str, Str).optional(),
  lookalike: z.array(Str).optional(),
});

export const HelperSignatureSchema = z.strictObject({ key_id: Str, alg: Str, sig: Str });

export const ApproveRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("approve"),
  nonce: NonEmpty,
  key_dir: Str,
  prev: z.strictObject({ doc: Str, sig: HelperSignatureSchema }).nullable(),
  next_doc: Str,
  hints: HelperHintsSchema,
  timeout_s: Timeout,
});
export const RosterRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("roster"),
  nonce: NonEmpty,
  key_dir: Str,
  doc: Str,
  timeout_s: Timeout,
});
export const DescribeRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("describe"),
  nonce: Str.optional(),
  prev_doc: Str.optional(),
  next_doc: Str,
  hints: HelperHintsSchema.optional(),
});
export const DescribeRosterRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("describe_roster"),
  nonce: Str.optional(),
  doc: Str,
});
export const PublicKeyRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("public_key"),
  nonce: Str.optional(),
  key_dir: Str,
});
export const CheckRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("check"),
  nonce: Str.optional(),
  line: Str,
  decision: z
    .enum([
      "allow",
      "not_now",
      "timeout",
      "allow_key_replaced",
      "allow_second_key_replaced",
      "allow_untick_first",
      "caller_other_team",
      "caller_same_team",
      "caller_eval",
      "caller_node_env",
      "caller_other_script",
      "caller_measure",
      "allow_early",
    ])
    .optional(),
});

export const TeamHintsSchema = z.strictObject({
  ai_names: z.record(Str, Str).optional(),
  ai_baoboo_ids: z.record(Str, Str).optional(),
});
export const TEAM_WINDOW_MEMBERS_MAX = 8;
export const TeamMemberSchema = z.strictObject({
  key_dir: Str,
  prev: z.strictObject({ doc: Str, sig: HelperSignatureSchema }).nullable(),
  next_doc: Str,
});
export const TeamRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("team"),
  nonce: NonEmpty,
  members: z.array(TeamMemberSchema).min(1).max(TEAM_WINDOW_MEMBERS_MAX),
  hints: TeamHintsSchema,
  timeout_s: Timeout,
});
export const DescribeTeamRequestSchema = z.strictObject({
  v: Version,
  op: z.literal("describe_team"),
  nonce: Str.optional(),
  members: z
    .array(z.strictObject({ prev_doc: Str.optional(), next_doc: Str }))
    .min(1)
    .max(TEAM_WINDOW_MEMBERS_MAX),
  hints: TeamHintsSchema.optional(),
});

export const HelperRequestSchema = z.discriminatedUnion("op", [
  ApproveRequestSchema,
  RosterRequestSchema,
  DescribeRequestSchema,
  DescribeRosterRequestSchema,
  PublicKeyRequestSchema,
  CheckRequestSchema,
  RepinRequestSchema,
  DescribeRepinRequestSchema,
  TeamRequestSchema,
  DescribeTeamRequestSchema,
]);
export type HelperRequest = z.infer<typeof HelperRequestSchema>;
export const HELPER_OPS = [
  "approve",
  "roster",
  "describe",
  "describe_roster",
  "public_key",
  "check",
  "repin",
  "describe_repin",
  "team",
  "describe_team",
] as const;

const isWs = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const ESC: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

export function readStrictJson(text: string): { ok: true; value: unknown } | { ok: false } {
  let i = 0;
  let depth = 0;
  const fail = (): never => {
    throw new SyntaxError("strict json");
  };
  const ws = (): void => {
    while (i < text.length && isWs(text.charCodeAt(i))) i++;
  };
  const hex4 = (): number => {
    const h = text.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(h)) fail();
    i += 4;
    return parseInt(h, 16);
  };
  const str = (): string => {
    i++;
    let out = "";
    for (;;) {
      if (i >= text.length) fail();
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        i++;
        return out;
      }
      if (c < 0x20) fail();
      if (c !== 0x5c) {
        if (isHigh(c)) {
          if (!isLow(text.charCodeAt(i + 1))) fail();
          out += text.slice(i, i + 2);
          i += 2;
        } else {
          if (isLow(c)) fail();
          out += text[i];
          i++;
        }
        continue;
      }
      const e = text[i + 1];
      i += 2;
      if (e === undefined) fail();
      if (e !== "u") {
        const v = ESC[e!];
        if (v === undefined) fail();
        out += v;
        continue;
      }
      const cp = hex4();
      if (isLow(cp)) fail();
      if (isHigh(cp)) {
        if (text[i] !== "\\" || text[i + 1] !== "u") fail();
        i += 2;
        const lo = hex4();
        if (!isLow(lo)) fail();
        out += String.fromCharCode(cp, lo);
      } else out += String.fromCharCode(cp);
    }
  };
  const num = (): number => {
    const s = i;
    if (text[i] === "0") i++;
    else while (i < text.length && text[i]! >= "0" && text[i]! <= "9") i++;
    const n = text[i];
    if (n === "." || n === "e" || n === "E" || (n !== undefined && n >= "0" && n <= "9")) fail();
    if (i - s > 16) fail();
    const v = Number(text.slice(s, i));
    if (v > Number.MAX_SAFE_INTEGER) fail();
    return v;
  };
  const lit = (w: string, v: unknown): unknown => {
    if (text.slice(i, i + w.length) !== w) fail();
    i += w.length;
    return v;
  };
  const value = (): unknown => {
    ws();
    if (i >= text.length) fail();
    const c = text[i]!;
    if (c === "{" || c === "[") {
      if (++depth > 64) fail();
      const isObj = c === "{";
      const close = isObj ? "}" : "]";
      i++;
      const o: Record<string, unknown> = {};
      const a: unknown[] = [];
      const seen = new Set<string>();
      ws();
      if (text[i] === close) {
        i++;
        depth--;
        return isObj ? o : a;
      }
      for (;;) {
        if (isObj) {
          ws();
          if (text[i] !== '"') fail();
          const k = str();
          const nk = k.normalize("NFC");
          if (seen.has(nk)) fail();
          seen.add(nk);
          ws();
          if (text[i] !== ":") fail();
          i++;
          Object.defineProperty(o, k, {
            value: value(),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else a.push(value());
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === close) {
          i++;
          depth--;
          return isObj ? o : a;
        }
        fail();
      }
    }
    if (c === '"') return str();
    if (c === "t") return lit("true", true);
    if (c === "f") return lit("false", false);
    if (c === "n") return lit("null", null);
    if (c >= "0" && c <= "9") return num();
    return fail();
  };
  try {
    const v = value();
    ws();
    if (i !== text.length) fail();
    return { ok: true, value: v };
  } catch {
    return { ok: false };
  }
}

export function helperLineAccepted(line: string): boolean {
  if (line.includes("\n") || line.includes("\r") || Buffer.byteLength(line, "utf8") >= 1_048_576)
    return false;
  const r = readStrictJson(line);
  return r.ok && HelperRequestSchema.safeParse(r.value).success;
}

export function encodeHelperRequest(req: unknown): string | undefined {
  const line = JSON.stringify(req);
  return typeof line === "string" && helperLineAccepted(line) ? line : undefined;
}

export const ApprovalAllowAnswerSchema = z.strictObject({
  nonce: Str,
  decision: z.literal("allow"),
  doc: Str,
  sig: z.strictObject({ key_id: Str, alg: z.literal("ed25519"), sig: Str }),
  dwell_ms: z.number().int().min(0).optional(),
});
export const TeamAllowAnswerSchema = z.strictObject({
  nonce: Str,
  decision: z.literal("allow"),
  docs: z
    .array(
      z.strictObject({
        doc: Str,
        sig: z.strictObject({ key_id: Str, alg: z.literal("ed25519"), sig: Str }),
      }),
    )
    .min(1)
    .max(TEAM_WINDOW_MEMBERS_MAX),
  dwell_ms: z.number().int().min(0).optional(),
});
export const ApprovalDenyAnswerSchema = z.strictObject({ nonce: Str, decision: z.literal("deny") });
export const ApprovalRefusedAnswerSchema = z.strictObject({
  nonce: Str,
  decision: z.literal("refused"),
  reason: z.string().regex(/^caller(_[a-z]+)?$/),
});
export const HelperCardSchema = z.strictObject({
  kind: Str,
  question: Str,
  rows: z.array(Str),
  note: Str,
  allow: Str,
  confirm_digits: Str.optional(),
  title: Str.optional(),
  ticks: z.array(z.strictObject({ id: Str, label: Str })).optional(),
});
export const DescribeAnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), card: HelperCardSchema }),
  z.strictObject({ ok: z.literal(false), reason: Str }),
]);
export const PublicKeyAnswerSchema = z.union([
  z.strictObject({ public_key: z.null() }),
  z.strictObject({ public_key: Str, key_id: Str }),
]);
const CheckRunShape = {
  answer: z.record(Str, z.unknown()),
  test_public_key: Str,
  test_key_created: z.boolean(),
};
const checkRun = <T extends z.ZodRawShape>(shape: T) =>
  z.strictObject({ ...CheckRunShape, ...shape });
const CheckRunSchema = z.union([
  checkRun({
    ok: z.literal(true),
    op: z.enum(["approve", "roster", "repin", "team"]),
    card: HelperCardSchema,
    presented: z.boolean(),
  }),
  checkRun({
    ok: z.literal(true),
    op: z.enum([
      "describe",
      "describe_roster",
      "public_key",
      "check",
      "describe_repin",
      "describe_team",
    ]),
  }),
  checkRun({ ok: z.literal(false), stage: z.enum(["envelope", "prepare", "caller"]), reason: Str }),
]);
export const CheckAnswerSchema = z.intersection(
  CheckRunSchema,
  z.object({ again: CheckRunSchema }),
);
