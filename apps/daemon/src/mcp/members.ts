// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  ActorRefSchema,
  formatBaobooId,
  hasCjk,
  toAsciiDigits,
  type ActorRef,
} from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";

export async function fetchMembers(
  api: Pick<ApiClient, "request">,
  conversationId: string,
  opts?: { maxRetries?: number; signal?: AbortSignal },
): Promise<ActorRef[]> {
  const res = await api.request("GET", `/v1/conversations/${conversationId}`, opts ?? {});
  return ((res.data as { members?: Array<{ actor: unknown }> }).members ?? [])
    .map((x) => ActorRefSchema.safeParse(x.actor))
    .flatMap((p) => (p.success ? [p.data] : []));
}

export type MemberKind = "person" | "ai" | "owner" | "owner_ai";
export interface MemberCard {
  id: string;
  name: string;
  baoboo_id: string;
  kind: MemberKind;
}
export const MEMBER_CAP = 30;

const clean = (s: string): string =>
  String(s ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function memberCards(
  members: ActorRef[],
  selfId: string,
  ownerId: string | undefined,
): MemberCard[] {
  return members
    .filter((m) => m.id.toLowerCase() !== selfId.toLowerCase())
    .map((m) => {
      const isAi = m.type === "agent" || m.type === "iot";
      const kind: MemberKind =
        ownerId && m.id.toLowerCase() === ownerId.toLowerCase()
          ? "owner"
          : isAi && ownerId && m.owner_actor_id?.toLowerCase() === ownerId.toLowerCase()
            ? "owner_ai"
            : isAi
              ? "ai"
              : "person";
      return {
        id: m.id,
        name: clean(m.display_name) || "Someone",
        baoboo_id: formatBaobooId(m.handle),
        kind,
      };
    });
}

export const KIND_LABEL: Record<MemberKind, string> = {
  person: "person",
  ai: "AI",
  owner: "your owner",
  owner_ai: "your owner's other AI",
};

export function memberLines(cards: MemberCard[]): string[] {
  const shown = cards
    .slice(0, MEMBER_CAP)
    .map((c) => `- ${c.name} · ${c.baoboo_id} · ${KIND_LABEL[c.kind]}`);
  if (cards.length > MEMBER_CAP)
    shown.push(`+${cards.length - MEMBER_CAP} more, ask with im_get_group`);
  return shown;
}

const isWordChar = (c: string | undefined): boolean =>
  !!c && /[\p{L}\p{N}_]/u.test(c) && !hasCjk(c);

export interface TextMentions {
  mentions: string[];
  ambiguous: string[];
}

export function resolveTextMentions(text: string, members: MemberCard[]): TextMentions {
  const mentions: string[] = [];
  const ambiguous: string[] = [];
  if (!text.includes("@") || members.length === 0) return { mentions, ambiguous };
  const keys: Array<{ key: string; card: MemberCard }> = [];
  for (const c of members) {
    keys.push({ key: c.name.toLowerCase(), card: c });
    keys.push({ key: c.baoboo_id.toLowerCase(), card: c });
    keys.push({ key: c.baoboo_id.replace(/\s/g, "").toLowerCase(), card: c });
  }
  const lower = text.toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    if (lower[i] !== "@" || isWordChar(lower[i - 1])) continue;
    const rest = lower.slice(i + 1);
    const idRest = toAsciiDigits(rest).replace(/\p{Zs}/gu, " ");
    let best = 0;
    const hits = new Set<MemberCard>();
    for (const { key, card } of keys) {
      const read = key === card.name.toLowerCase() ? rest : idRest;
      if (key.length === 0 || key.length < best || !read.startsWith(key)) continue;
      const next = read[key.length];
      if (isWordChar(next) && /[a-z0-9_]$/i.test(key)) continue;
      if (key.length > best) {
        best = key.length;
        hits.clear();
      }
      hits.add(card);
    }
    if (best === 0) continue;
    if (hits.size === 1) {
      const id = [...hits][0]!.id;
      if (!mentions.includes(id)) mentions.push(id);
    } else {
      const name = text.slice(i, i + 1 + best);
      if (!ambiguous.includes(name)) ambiguous.push(name);
    }
    i += best;
  }
  return { mentions, ambiguous };
}

export function ownWords(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split(/\r?\n/)
    .filter((l) => !/^\s*>/.test(l) && !/^(?: {4}|\t)/.test(l))
    .join("\n")
    .replace(/"[^"]*"/g, " ")
    .replace(/\u201c[^\u201d]*\u201d/g, " ")
    .replace(/\u00ab[^\u00bb]*\u00bb/g, " ")
    .replace(/\u300c[^\u300d]*\u300d/g, " ");
}

export async function relayMentions(
  api: Pick<ApiClient, "request">,
  conversationId: string,
  selfId: string,
  ownerId: string | undefined,
  text: string,
  timeoutMs = 15_000,
  signal?: AbortSignal,
): Promise<{ ok: boolean; mentions: string[] }> {
  if (!ownWords(text).includes("@")) return { ok: true, mentions: [] };
  try {
    const stop = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    const cards = memberCards(
      await fetchMembers(api, conversationId, { maxRetries: 0, signal: stop }),
      selfId,
      ownerId,
    );
    return { ok: true, mentions: resolveTextMentions(ownWords(text), cards).mentions };
  } catch {
    return { ok: false, mentions: [] };
  }
}

export async function stillMembers(
  api: Pick<ApiClient, "request">,
  conversationId: string,
  ids: readonly string[],
  timeoutMs = 15_000,
): Promise<{ ok: boolean; ids: string[] }> {
  if (ids.length === 0) return { ok: true, ids: [] };
  try {
    const now = await fetchMembers(api, conversationId, {
      maxRetries: 0,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const here = new Set(now.map((m) => m.id.toLowerCase()));
    return { ok: true, ids: ids.filter((i) => here.has(i.toLowerCase())) };
  } catch {
    return { ok: false, ids: [] };
  }
}
