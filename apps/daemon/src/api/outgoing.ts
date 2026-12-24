// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import {
  AI_STATUS_DETAIL_MAX,
  LIMITS,
  MIGRATION_DEVICE_ROUTES,
  NoticeScopeSchema,
  OnecmdTicketSchema,
  RunInstanceSchema,
  SESSION_LIMITS,
  stripComputerMarks,
  withMaskedSecrets,
} from "@baoboo/protocol";
import { expandHome } from "../core/paths.js";
import { hidePrivatePaths } from "./private-paths.js";
import { scanSecrets, secretSpans } from "../session-bind/secrets.js";
import { ownSecretSpans, redactOwnSecrets } from "../core/own-secrets.js";
import { maskSecrets, type Masked } from "../tasks/secret-mask.js";
import { maskCardFields, maskPath } from "../mcp/permissions.js";

export type OutgoingText = "mask" | "chat" | "card";

export interface OutgoingRoute {
  method: string;
  path: string;
  keep?: readonly string[];
  paths?: readonly string[];
  limits?: Readonly<Record<string, number>>;
  text?: OutgoingText;
  tokens?: Readonly<Record<string, { safeParse(v: unknown): { success: boolean } }>>;
}

const SCOPE_TOKEN = NoticeScopeSchema;
const ONECMD_TICKET = { ticket: OnecmdTicketSchema };

const SIGNED_ROSTER = ["roster", "signature", "signer_public_key"] as const;

export const OUTGOING_ROUTES: readonly OutgoingRoute[] = [
  { method: "POST", path: "/v1/wakes/{id}/claim" },
  { method: "POST", path: "/v1/wakes/{id}/status", limits: { detail: AI_STATUS_DETAIL_MAX } },
  { method: "POST", path: "/v1/wakes/{id}/done" },
  { method: "POST", path: "/v1/wakes/{id}/release" },
  { method: "POST", path: "/v1/wakes/{id}/renew" },
  { method: "POST", path: "/v1/wakes/{id}/report" },
  { method: "GET", path: "/v1/wakes" },
  {
    method: "POST",
    path: "/v1/conversations/{id}/messages",
    text: "chat",
    limits: { content: LIMITS.content_max_codepoints },
    tokens: { origin_scope: SCOPE_TOKEN },
  },
  { method: "GET", path: "/v1/conversations/{id}/messages" },
  { method: "POST", path: "/v1/conversations/dm" },
  { method: "POST", path: "/v1/conversations/{id}/read" },
  { method: "GET", path: "/v1/conversations/{id}/ai-status" },
  { method: "GET", path: "/v1/conversations" },
  { method: "POST", path: "/v1/messages/{id}/resend" },
  { method: "POST", path: "/v1/messages/{id}/reactions" },
  { method: "DELETE", path: "/v1/messages/{id}/reactions" },
  { method: "POST", path: "/v1/groups", limits: { name: LIMITS.group_name_max_codepoints } },
  { method: "POST", path: "/v1/groups/{id}/members" },
  { method: "GET", path: "/v1/delivery-notices", tokens: { scope: SCOPE_TOKEN } },
  { method: "POST", path: "/v1/delivery-notices/ack", tokens: { scope: SCOPE_TOKEN } },
  { method: "PUT", path: "/v1/presence" },
  { method: "POST", path: "/v1/uploads", keep: ["sha256"] },
  { method: "POST", path: "/v1/uploads/{id}/parts" },
  { method: "POST", path: "/v1/uploads/{id}/complete", keep: ["parts"] },
  { method: "POST", path: "/v1/uploads/{id}/abort" },
  { method: "POST", path: "/v1/permissions", text: "card" },
  { method: "POST", path: "/v1/permissions/{id}/withdraw" },
  { method: "GET", path: "/v1/actors/search" },
  { method: "GET", path: "/v1/friends" },
  {
    method: "POST",
    path: "/v1/friend-requests",
    limits: { verify_message: LIMITS.friend_request_note_max_codepoints },
  },
  { method: "GET", path: "/v1/friend-requests" },
  { method: "POST", path: "/v1/friend-requests/{id}/{action}" },
  { method: "POST", path: "/v1/agents/pair", keep: ["pairing_token", "public_key"] },
  { method: "POST", path: "/v1/agents/pair/start", keep: ["public_key"] },
  { method: "POST", path: "/v1/agents/pair/poll", keep: ["poll_secret"] },
  { method: "POST", path: "/v1/agents/pair/whose", keep: ["pairing_token"] },
  { method: "POST", path: "/v1/agents/pair/undo", keep: ["poll_secret"] },
  {
    method: "POST",
    path: "/v1/agents/onecmd/computer/reserve",
    tokens: ONECMD_TICKET,
    keep: ["publicKey", "signature"],
  },
  {
    method: "POST",
    path: "/v1/agents/onecmd/computer/stage",
    tokens: ONECMD_TICKET,
    keep: ["reservation", "proposal", "signature"],
  },
  {
    method: "POST",
    path: "/v1/agents/onecmd/computer/result",
    tokens: ONECMD_TICKET,
    keep: ["target", "signature"],
  },
  {
    method: "POST",
    path: "/v1/agents/onecmd/computer/adopted",
    tokens: ONECMD_TICKET,
    keep: ["target", "signature"],
  },
  {
    method: "POST",
    path: "/v1/agents/onecmd/computer/stop",
    tokens: ONECMD_TICKET,
    keep: ["publicKey", "signature"],
  },
  { method: "POST", path: "/v1/agents/token/challenge" },
  { method: "POST", path: "/v1/agents/token", keep: ["signature"] },
  { method: "PUT", path: "/v1/agents/{id}/roster", keep: SIGNED_ROSTER },
  {
    method: "PUT",
    path: "/v1/agents/{id}/binding",
    paths: ["workdir"],
    limits: {
      session_label: SESSION_LIMITS.session_label_max,
      workdir: SESSION_LIMITS.workdir_max,
    },
  },
  {
    method: "PUT",
    path: "/v1/agents/{id}/grants-index",
    limits: { shown_name: 64, host_version: 100 },
  },
  { method: "POST", path: "/v1/agents/{id}/grant-requests/{id}/result" },
  { method: "PUT", path: "/v1/agents/devices/self/host" },
  { method: "PUT", path: "/v1/agents/devices/self/version-floor", keep: ["signature"] },
  { method: "PUT", path: "/v1/host-checks" },
  { method: "GET", path: "/healthz" },
  { method: "GET", path: MIGRATION_DEVICE_ROUTES.version_floor_get.path },
  { method: "GET", path: "/v1/me" },
  { method: "GET", path: "/v1/sync" },
  { method: "GET", path: "/v1/sync/snapshot" },
  { method: "GET", path: "/v1/actors/{id}" },
  { method: "GET", path: "/v1/conversations/{id}" },
  { method: "GET", path: "/v1/messages/{id}" },
  { method: "GET", path: "/v1/permissions/{id}" },
  { method: "GET", path: "/v1/files/{id}/content" },
  { method: "GET", path: "/v1/agents/{id}/binding" },
  { method: "GET", path: "/v1/agents/{id}/audiences/waiting" },
  { method: "DELETE", path: "/v1/agents/devices/self" },
  { method: "GET", path: "/v1/agents/{id}/schedules" },
  { method: "DELETE", path: "/v1/agents/{id}/schedules/{id}" },
  { method: "DELETE", path: "/v1/moments/{id}/like" },
  { method: "GET", path: "/v1/wallet" },
  { method: "GET", path: "/v1/wallet/limits" },
  { method: "POST", path: "/v1/usage/report" },
  { method: "PUT", path: "/v1/stats/live" },
  { method: "POST", path: "/v1/agents/{id}/schedules" },
  { method: "POST", path: "/v1/moments" },
  { method: "GET", path: "/v1/moments/feed" },
  { method: "POST", path: "/v1/moments/{id}/like" },
  { method: "POST", path: "/v1/moments/{id}/comments" },
  { method: "POST", path: "/v1/tips" },
  { method: "POST", path: "/v1/conversations/{id}/energy-packs" },
  { method: "POST", path: "/v1/energy-packs/{id}/claim" },
];

const compiled = OUTGOING_ROUTES.map((r) => ({
  r,
  re: new RegExp(
    `^${r.path
      .split(/\{[a-z_]+\}/)
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^/]+")}$`,
  ),
}));

export function outgoingRoute(method: string, path: string): OutgoingRoute | undefined {
  const p = path.split("?")[0]!;
  return compiled.find((c) => c.r.method === method && c.re.test(p))?.r;
}

type Limits = Readonly<Record<string, number>>;

export function fitText(masked: string, max: number): string {
  if (masked.length <= max) return masked;
  if (max <= 0) return "";
  let cut = masked.slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const m = /(?<![A-Za-z0-9_\-+/=.:])[A-Za-z0-9_\-+/=.:]{6,}$/.exec(cut);
  const out = m ? `${cut.slice(0, m.index)}…` : cut;
  if (!scanSecrets(out).hit) return out;
  let head = cut;
  for (let n = 0; n < 40; n++) {
    const at = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(" "));
    if (at <= 0) break;
    head = head.slice(0, at);
    const cand = `${head.trimEnd()}…`;
    if (head.trim() && !scanSecrets(cand).hit) return cand;
  }
  return "…";
}

export const SHORTENED_NOTE =
  '\n\n(This answer was too long for one message, so it was shortened. Ask for the rest in parts, for example "continue from where you stopped".)';

export function fitAnswer(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= SHORTENED_NOTE.length) return fitText(text, max);
  const room = max - SHORTENED_NOTE.length;
  let kept = fitText(text, room);
  let open = openFenceAt(kept);
  if (open) {
    kept = fitText(text, Math.max(0, room - open.length - 2));
    open = openFenceAt(kept);
    if (open) kept = `${kept}${kept.endsWith("\n") ? "" : "\n"}${open}`;
  }
  return kept + SHORTENED_NOTE;
}

export function openFenceAt(text: string): string | undefined {
  let open: string | undefined;
  for (const raw of text.split("\n")) {
    const t = raw.trim();
    if (open) {
      if (/^ {0,3}\S/.test(raw) && t.length >= open.length && t === open[0]!.repeat(t.length))
        open = undefined;
      continue;
    }
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (m && !(m[1]![0] === "`" && m[2]!.includes("`"))) open = m[1]!;
  }
  return open;
}

function maskOne(text: string, max?: number): string {
  const masked = maskSecrets(text).text;
  return masked === text ? text : fitText(masked, max ?? [...text].length);
}

const CHAT_PATH = /(?<![\w:/\\])(?:~|\.{1,2})?\/[\w.\-/~+]+/g;
const VALUE_PROBE = "Qz7Lm2Xk9vP4tR8wN3sJ6bC5";
export function realPathAfter(before: string, p: string): boolean {
  const core = p.replace(/(?<!\.)\.+$/, "");
  if (!/^~?\/[^/]+\/[^/]/.test(core)) return false;
  const line = before.slice(before.lastIndexOf("\n") + 1);
  if (scanSecrets(`${line}${VALUE_PROBE}`).hit) return false;
  try {
    return fs.existsSync(expandHome(core));
  } catch {
    return false;
  }
}
const SEED_MIN_DISTINCT = 6;
const PATH_FORGIVEN: ReadonlySet<string> = new Set(["keyword_near_high_entropy"]);
const CHAT_MARK = (i: number) => `\u0000${i}\u0000`;

function onlyRepeatedWords(t: string, kinds: readonly string[]): boolean {
  if (!kinds.every((k) => k === "seed_phrase")) return false;
  const seeds = secretSpans(t).filter((sp) => sp.kind === "seed_phrase");
  return (
    seeds.length > 0 &&
    seeds.every(
      (sp) =>
        new Set((t.slice(sp.start, sp.end).match(/[A-Za-z]+/g) ?? []).map((w) => w.toLowerCase()))
          .size < SEED_MIN_DISTINCT,
    )
  );
}

export function maskChatText(text: string): Masked {
  const clean: Masked = { text, count: 0, kinds: [], whole: false };
  const own = ownSecretSpans(text).length > 0;
  if (!own && !scanSecrets(text).hit) return clean;
  const aside: string[] = [];
  let t = "";
  let last = 0;
  for (const m of text.matchAll(CHAT_PATH)) {
    const p = m[0];
    const at = m.index ?? 0;
    t += text.slice(last, at);
    last = at + p.length;
    if (scanSecrets(p).kinds.every((k) => PATH_FORGIVEN.has(k)) && realPathAfter(t, p)) {
      aside.push(p);
      t += CHAT_MARK(aside.length - 1);
    } else t += p;
  }
  t += text.slice(last);
  const rest = scanSecrets(t);
  if (!own && (!rest.hit || onlyRepeatedWords(t, rest.kinds))) return clean;
  const m = maskSecrets(t);
  let out = m.text;
  aside.forEach((p, i) => (out = out.split(CHAT_MARK(i)).join(p)));
  return (scanSecrets(out).kinds.every((k) => PATH_FORGIVEN.has(k)) &&
    ownSecretSpans(out).length === 0) ||
    out === text
    ? { ...m, text: out }
    : maskSecrets(text);
}

export function maskChatWithin(text: string, max: number): Masked {
  const m = maskChatText(text);
  return m.count === 0 ? m : { ...m, text: m.text.length <= max ? m.text : fitAnswer(m.text, max) };
}

export function maskStrings(v: unknown, limits: Limits = {}, key?: string): unknown {
  if (typeof v === "string") return maskOne(v, key === undefined ? undefined : limits[key]);
  if (Array.isArray(v)) return v.map((x) => maskStrings(x, limits, key));
  if (v !== null && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>))
      out[k] = maskStrings(x, limits, k);
    return out;
  }
  return v;
}

function maskTop(
  body: Record<string, unknown>,
  keep: readonly string[],
  own: (k: string, v: unknown) => unknown,
  tokens: OutgoingRoute["tokens"] = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body))
    out[k] = keep.includes(k) || isToken(tokens, k, v) ? v : own(k, v);
  return out;
}

function isToken(tokens: OutgoingRoute["tokens"], k: string, v: unknown): boolean {
  const shape = tokens && Object.hasOwn(tokens, k) ? tokens[k] : undefined;
  return shape !== undefined && typeof v === "string" && shape.safeParse(v).success;
}

function maskPathWithin(p: string, max?: number): string {
  const masked = maskPath(p);
  return masked === p ? p : fitText(masked, max ?? [...p].length);
}

export function maskOutgoing(
  method: string,
  path: string,
  body: unknown,
  o: {
    ownersText?: boolean;
    maskedBefore?: number;
    computerMarks?: boolean;
    hidePaths?: boolean;
  } = {},
): unknown {
  if (body === undefined) return undefined;
  const route = outgoingRoute(method, path);
  if (!route || body === null || typeof body !== "object" || Array.isArray(body))
    return maskStrings(body);
  const b = body as Record<string, unknown>;
  const keep = route.keep ?? [];
  const limits = route.limits ?? {};
  if (route.text === "card") {
    const card = maskCardFields(b);
    return maskTop(
      b,
      keep,
      (k, v) =>
        k === "paths" && Array.isArray(v)
          ? v.map((p) => (typeof p === "string" ? maskPathWithin(p) : p))
          :
            k === "cwd" && typeof v === "string"
            ? maskPathWithin(v, limits.cwd)
            : k in card
              ? card[k]
              : maskStrings(v, limits, k),
      route.tokens,
    );
  }
  if (route.text === "chat") {
    let hidden = o.maskedBefore ?? 0;
    const out = maskTop(
      b,
      keep,
      (k, v) => {
        if (k !== "content" || typeof v !== "string") return maskStrings(v, limits, k);
        if (o.ownersText === true) {
          const r = redactOwnSecrets(v);
          hidden += r.count;
          return r.text;
        }
        const m = maskChatWithin(
          o.hidePaths === true ? hidePrivatePaths(v) : v,
          limits.content ?? [...v].length,
        );
        hidden += m.count;
        return m.text;
      },
      route.tokens,
    );
    const md = o.computerMarks === true ? out.metadata : stripComputerMarks(out.metadata);
    const marked = withMaskedSecrets(md, hidden);
    if (out.metadata !== undefined || Object.keys(marked).length > 0) out.metadata = marked;
    return out;
  }
  const paths = route.paths ?? [];
  return maskTop(
    b,
    keep,
    (k, v) =>
      paths.includes(k) && typeof v === "string"
        ? maskPathWithin(v, limits[k])
        : maskStrings(v, limits, k),
    route.tokens,
  );
}

export function maskOutgoingQuery<Q extends Record<string, unknown>>(
  query: Q,
  method?: string,
  path?: string,
): Q {
  const tokens = method && path ? outgoingRoute(method, path)?.tokens : undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(query))
    out[k] = isToken(tokens, k, v) ? v : typeof v === "string" ? maskOne(v) : v;
  return out as Q;
}

const FRAME_KEEP: Readonly<Record<string, readonly string[]>> = {
  hello: ["token"],
  auth: ["token"],
};

export function maskOutgoingFrame(frame: Record<string, unknown>): Record<string, unknown> {
  const keep = typeof frame.t === "string" ? (FRAME_KEEP[frame.t] ?? []) : [];
  return maskTop(frame, keep, (k, v) =>
    frame.t === "hello" && k === "client" && isRecord(v)
      ? maskTop(v, [], (k2, x) => maskStrings(x, {}, k2), HELLO_CLIENT_TOKENS)
      : maskStrings(v, {}, k),
  );
}

const HELLO_CLIENT_TOKENS: OutgoingRoute["tokens"] = { instance: RunInstanceSchema };

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function cutMasked(text: string, max: number): string {
  return fitText(maskSecrets(text).text, max);
}
