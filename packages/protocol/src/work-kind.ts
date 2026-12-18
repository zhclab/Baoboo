// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { tolerantEnum } from "./common.js";

export const WORK_KINDS = ["new_work", "reply"] as const;
export const WorkKindSchema = z.enum(WORK_KINDS);
export const WorkKindTolerantSchema = tolerantEnum(WORK_KINDS);
export type WorkKind = z.infer<typeof WorkKindSchema>;

export const NEW_WORK_LIMITS = { per_ai_per_conversation_per_hour: 12 } as const;

export const WORK_KIND_REFUSALS = [
  "new_work_with_reply_to",
  "new_work_with_wake",
  "new_work_rate",
] as const;
export type WorkKindRefusal = (typeof WORK_KIND_REFUSALS)[number];

export const WORK_KIND_IGNORED = [
  "answers_claimed_wake",
  "inside_reply_window",
  "addresses_trace_member",
  "nobody_addressed",
] as const;
export type WorkKindIgnored = (typeof WORK_KIND_IGNORED)[number];

export function checkWorkKind(x: {
  work_kind?: WorkKind | undefined;
  reply_to?: string | null | undefined;
  wake_id?: string | undefined;
}): WorkKindRefusal | null {
  if (x.work_kind !== "new_work") return null;
  if (x.reply_to) return "new_work_with_reply_to";
  if (x.wake_id) return "new_work_with_wake";
  return null;
}

export interface WorkKindServerFacts {
  holds_claimed_wake: boolean;
  inside_reply_window: boolean;
  new_traces_last_hour: number;
}

export type WorkKindDecision =
  { ok: true; kind: WorkKind; ignored?: WorkKindIgnored } | { ok: false; reason: WorkKindRefusal };

export function resolveWorkKind(
  x: {
    work_kind?: WorkKind | undefined;
    reply_to?: string | null | undefined;
    wake_id?: string | undefined;
  } & ({ sender_type: "human" } | ({ sender_type: "agent" } & WorkKindServerFacts)),
): WorkKindDecision {
  const bad = checkWorkKind(x);
  if (bad) return { ok: false, reason: bad };
  if (x.work_kind !== "new_work") return { ok: true, kind: "reply" };
  if (x.sender_type === "human") return { ok: true, kind: "new_work" };
  if (x.holds_claimed_wake) return { ok: true, kind: "reply", ignored: "answers_claimed_wake" };
  if (x.inside_reply_window) return { ok: true, kind: "reply", ignored: "inside_reply_window" };
  if (x.new_traces_last_hour >= NEW_WORK_LIMITS.per_ai_per_conversation_per_hour)
    return { ok: false, reason: "new_work_rate" };
  return { ok: true, kind: "new_work" };
}

export function hopCountFor(
  kind: WorkKind,
  sender_type: "human" | "agent",
  answeredHopCount: number,
): number {
  if (sender_type === "human") return 0;
  return kind === "new_work" ? 1 : answeredHopCount + 1;
}

export function countsTowardLoopGuard(kind: WorkKind | null | undefined): boolean {
  return kind !== "new_work";
}

export function countsTowardHourlyLimit(sender_type: "human" | "agent"): boolean {
  return sender_type === "agent";
}

export function originHumanFor(
  x:
    | { sender_type: "human"; sender_id: string }
    | { sender_type: "agent"; inherited: string | null },
): string | null {
  return x.sender_type === "human" ? x.sender_id : x.inherited;
}
