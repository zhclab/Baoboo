// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { HostRules } from "../../session-bind/host-rules.js";
import { transcriptKind } from "../../session-bind/conformance.js";
import type { TranscriptRecord } from "../../session-bind/transcript.js";
import { addedRole, kindOnRecord, lastTurnReading, onChain } from "../../session-bind/turns.js";

export const CHAIN_TYPES: ReadonlySet<string> = new Set([
  "user",
  "assistant",
  "system",
  "attachment",
  "queue-operation",
  "progress",
  "summary",
]);
export const MAX_LEARNED_KINDS = 8;
const KIND_NAME = /^[a-z][a-z0-9-]{0,63}$/;

export type LearnResult = { ok: true; kinds: string[] } | { ok: false; why: string };

export interface ProbeTranscript {
  records: TranscriptRecord[];
  done: boolean;
}

export function withLearnedKinds(
  rules: HostRules,
  version: string,
  kinds: readonly string[],
): HostRules {
  if (kinds.length === 0) return rules;
  const had = rules.kinds?.[version] ?? [];
  const add = kinds
    .filter((k) => !had.some((h) => h.name === k))
    .map((name) => ({ name, role: "trailing" as const }));
  return { ...rules, kinds: { ...(rules.kinds ?? {}), [version]: [...had, ...add] } };
}

export function learnKinds(
  files: readonly ProbeTranscript[],
  rules: HostRules,
  version: string,
): LearnResult {
  const seen = new Map<string, TranscriptRecord[]>();
  for (const f of files)
    for (const r of f.records) {
      const kind = transcriptKind(r as Record<string, unknown>);
      if (kindOnRecord(kind) || addedRole(r, rules, version)) continue;
      const list = seen.get(kind) ?? [];
      list.push(r);
      seen.set(kind, list);
    }
  const kinds = [...seen.keys()].sort();
  if (kinds.length === 0) return { ok: true, kinds };
  if (kinds.length > MAX_LEARNED_KINDS) return { ok: false, why: "too_many_kinds" };
  for (const [kind, recs] of seen) {
    if (!KIND_NAME.test(kind) || CHAIN_TYPES.has(kind)) return { ok: false, why: "in_chain_kind" };
    if (recs.some((r) => onChain(r as Record<string, unknown>)))
      return { ok: false, why: "kind_on_chain" };
  }
  const table = withLearnedKinds(rules, version, kinds);
  for (const f of files) {
    const read = lastTurnReading(f.records, table).kind;
    if ((read === "ended") !== f.done) return { ok: false, why: "end_not_matched" };
    let lastAnswer = -1;
    for (let i = f.records.length - 1; i >= 0; i--)
      if (f.records[i]!.type === "assistant") {
        lastAnswer = i;
        break;
      }
    if (lastAnswer >= 0 && lastTurnReading(f.records.slice(0, lastAnswer), table).kind === "ended")
      return { ok: false, why: "end_not_matched" };
  }
  return { ok: true, kinds };
}
