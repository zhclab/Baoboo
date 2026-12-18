// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import type { AudienceAttestation } from "@baoboo/protocol";
import { evaluateAudience } from "./grants-audience.js";
import { signedIdRefusal } from "./signed-id.js";
import {
  resolveChatOnlyPermission,
  audienceFallbackApplies,
  resolveEffectiveGrant,
  type BudgetPreset,
  type GrantErrorCode,
  addressedHere,
  type GrantLevel,
  type GrantStoreState,
  type HostLevels,
} from "@baoboo/protocol";
import type { GrantStore, GrantStoreView } from "./grants-store.js";
import { applyLevelGates, levelOffered, type LevelGates } from "../tasks/admission.js";

export interface GrantEvalInput {
  sender: {
    id: string;
    type: "human" | "agent";
    handle?: string;
  };
  origin_human_id?: string | undefined;
  conversation_id: string;
  conversation_type: "dm" | "group";
  project_dir: string | undefined;
  host_levels: HostLevels;
  restrictions?:
    | {
        allowed?: boolean;
        level?: GrantLevel;
        budget?: BudgetPreset;
        tool_network?: boolean;
      }
    | undefined;
  now?: number;
  audience?: AudienceAttestation | undefined;
}

export type GrantRefusalReason = GrantErrorCode | "no_baoboo_id";

export type GrantEvaluation =
  | {
      ok: false;
      reason: GrantRefusalReason;
      store_state: GrantStoreState;
    }
  | {
      ok: true;
      level: GrantLevel;
      budget: BudgetPreset;
      tool_network: boolean;
      grants: Array<{ grant_id: string; rev: number }>;
      charged_actors: string[];
      epoch: number;
      share_epoch: number;
      rev_seq: number;
      store_state: "ok";
    };

export function sameDirectory(a: string, b: string): boolean {
  try {
    const x = fs.statSync(fs.realpathSync(a));
    const y = fs.statSync(fs.realpathSync(b));
    return x.isDirectory() && y.isDirectory() && x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

export function matchProjectDir(
  runtime: string | undefined,
  signed: readonly string[],
): string | undefined {
  if (runtime === undefined) return undefined;
  if (signed.includes(runtime)) return runtime;
  for (const s of signed) if (sameDirectory(runtime, s)) return s;
  return runtime;
}

const lower = (s: string | undefined): string | undefined => s?.toLowerCase();

export function evaluateGrant(
  store: GrantStore | GrantStoreView,
  x: GrantEvalInput,
): GrantEvaluation {
  const view = "read" in store ? store.read() : store;
  if (view.state !== "ok" || !view.document || !view.effective)
    return { ok: false, reason: "grant_store_unavailable", store_state: view.state };
  const doc = view.document;
  if (view.effective.stopped) return { ok: false, reason: "sharing_stopped", store_state: "ok" };
  const signedDirs = doc.source
    ? [doc.source.project_dir]
    : [...new Set(view.effective.grants.map((g) => g.project_dir))];
  const project = matchProjectDir(x.project_dir, signedDirs);
  if (project === undefined) return { ok: false, reason: "scope_mismatch", store_state: "ok" };
  const now = x.now ?? Date.now();
  const r = x.restrictions;
  const restrictions =
    r === undefined
      ? undefined
      : {
          ...(r.allowed === false ? { allowed: false } : {}),
          ...(r.level ? { level: r.level } : {}),
          ...(r.budget ? { budget: r.budget } : {}),
          ...(r.tool_network === false ? { tool_network: false } : {}),
        };
  const res = resolveEffectiveGrant({
    document: { ...doc, grants: view.effective.grants },
    store_state: "ok",
    sharing: true,
    sender: { id: lower(x.sender.id), type: x.sender.type },
    ...(x.origin_human_id ? { origin_human_id: lower(x.origin_human_id) } : {}),
    conversation_id: lower(x.conversation_id),
    conversation_type: x.conversation_type,
    project_dir: project,
    now: new Date(now).toISOString(),
    host_levels: x.host_levels,
    ...(restrictions ? { restrictions } : {}),
  });
  if (!res.ok) {
    if (audienceFallbackApplies(res.reason) && x.audience) {
      const originRes =
        x.sender.type === "agent" && x.origin_human_id
          ? resolveEffectiveGrant({
              document: { ...doc, grants: view.effective.grants },
              store_state: "ok",
              sharing: true,
              sender: { id: lower(x.origin_human_id), type: "human" },
              conversation_id: lower(x.conversation_id),
              conversation_type: x.conversation_type,
              project_dir: project,
              now: new Date(now).toISOString(),
              host_levels: x.host_levels,
            })
          : undefined;
      const a = evaluateAudience(view, {
        origin_person: !originRes
          ? undefined
          : originRes.ok
            ? {
                says: "admitted",
                grants: originRes.grant_ids.map((id) => ({
                  grant_id: id,
                  rev: view.effective!.grants.find((g) => g.grant_id === id)!.rev,
                })),
              }
            : audienceFallbackApplies(originRes.reason)
              ? { says: "nothing" }
              : { says: "refused" },
        sender: { id: lower(x.sender.id)!, type: x.sender.type },
        origin_human_id: lower(x.origin_human_id),
        conversation_id: lower(x.conversation_id)!,
        conversation_type: x.conversation_type,
        project_dir: project,
        host_levels: x.host_levels,
        allowed: restrictions?.allowed,
        budget: restrictions?.budget,
        audience: x.audience,
      });
      if (a) return a;
    }
    return { ok: false, reason: res.reason, store_state: "ok" };
  }
  const byId = new Map(view.effective.grants.map((g) => [g.grant_id, g]));
  if (x.audience && !addressedHere(x.audience, x.conversation_type, x.sender.type))
    return { ok: false, reason: "not_allowed", store_state: "ok" };
  if (
    x.sender.handle &&
    signedIdRefusal(view.effective.grants, res.grant_ids, [
      { id: x.sender.id, handle: x.sender.handle },
    ])
  )
    return { ok: false, reason: "permission_changed", store_state: "ok" };
  return {
    ok: true,
    level: res.level,
    budget: res.budget,
    tool_network: res.tool_network,
    grants: res.grant_ids.map((id) => ({ grant_id: id, rev: byId.get(id)!.rev })),
    charged_actors: res.charged_actors,
    epoch: doc.epoch,
    share_epoch: doc.share_epoch,
    rev_seq: view.log_seq,
    store_state: "ok",
  };
}

export function evaluateChatOnly(
  store: GrantStore | GrantStoreView,
  x: {
    has_source: boolean;
    has_project_dir: boolean;
    sender: { id: string; type: "human" | "agent" };
    sender_friend_approved: boolean;
    origin_human_id?: string | undefined;
    origin_friend_approved?: boolean | undefined;
    host_levels?: HostLevels | undefined;
    restrictions?: { allowed?: boolean; budget?: BudgetPreset } | undefined;
  },
):
  | { ok: true; level: "ask"; budget: BudgetPreset; charged_actors: string[] }
  | { ok: false; reason: GrantErrorCode } {
  const view = "read" in store ? store.read() : store;
  if (view.state !== "missing" || x.has_source || x.has_project_dir)
    return { ok: false, reason: "no_grant" };
  const res = resolveChatOnlyPermission({
    has_source: false,
    has_project_dir: false,
    sender: { id: lower(x.sender.id), type: x.sender.type },
    sender_friend_approved: x.sender_friend_approved,
    ...(x.origin_human_id ? { origin_human_id: lower(x.origin_human_id) } : {}),
    ...(x.origin_friend_approved !== undefined
      ? { origin_friend_approved: x.origin_friend_approved }
      : {}),
    ...(x.host_levels ? { host_levels: x.host_levels } : {}),
    ...(x.restrictions
      ? {
          restrictions: {
            ...(x.restrictions.allowed === false ? { allowed: false } : {}),
            ...(x.restrictions.budget ? { budget: x.restrictions.budget } : {}),
          },
        }
      : {}),
  });
  if (!res.ok) return { ok: false, reason: res.reason };
  return { ok: true, level: "ask", budget: res.budget, charged_actors: res.charged_actors };
}

function liveOnly(offered?: readonly GrantLevel[]): HostLevels {
  return {
    ask: { state: "unsupported" },
    sandbox: { state: "unsupported" },
    codrive: levelOffered("codrive", offered)
      ? { state: "supported" }
      : { state: "unsupported", reason: "level_not_offered" },
  };
}

export function liveLevels(
  gates: LevelGates | undefined,
  offered?: readonly GrantLevel[],
): HostLevels {
  return applyLevelGates(liveOnly(offered), gates);
}

export type LegacyGate =
  | { allowed: true; why: "no_grant_store" | "codrive_grant" | "owner_own" | "owner_turn" }
  | { allowed: false; why: "grant_store_unavailable" | GrantRefusalReason };

export function legacyLiveDeliveryAllowed(
  store: GrantStore,
  x: Omit<GrantEvalInput, "host_levels">,
): LegacyGate {
  const view = store.read();
  if (view.state === "missing") return { allowed: true, why: "no_grant_store" };
  const r = evaluateGrant(view, { ...x, host_levels: liveLevels(store.gatesFor(x.project_dir)) });
  if (!r.ok) return { allowed: false, why: r.reason };
  return r.level === "codrive"
    ? { allowed: true, why: "codrive_grant" }
    : { allowed: false, why: "level_unsupported" };
}

export function isPinnedOwnersOwn(
  x: Pick<GrantEvalInput, "sender" | "origin_human_id">,
  pinnedOwner: string | undefined,
): boolean {
  const pin = pinnedOwner?.toLowerCase();
  if (!pin || x.sender.type !== "human" || x.sender.id.toLowerCase() !== pin) return false;
  return x.origin_human_id === undefined || x.origin_human_id.toLowerCase() === pin;
}

export interface ShareStart {
  confirmed: boolean;
  stopped?: unknown;
  shareFromSeq?: number;
  workdir: string;
}

export function grantHistorySeq(view: GrantStoreView): number | undefined {
  if (view.state === "missing") return 0;
  if (view.state !== "ok" || !view.document) return undefined;
  return Math.max(view.log_seq, view.document.folded_rev_seq);
}

export function stopIsOfEarlierShare(view: GrantStoreView, share: ShareStart | undefined): boolean {
  if (view.state !== "ok" || !view.document || view.effective?.stopped !== true) return false;
  if (!share?.confirmed || share.stopped || share.shareFromSeq === undefined) return false;
  const folded = view.document.folded_rev_seq;
  const last = (view.log?.body.entries ?? [])
    .filter((e) => e.seq > folded && e.kind === "stop")
    .at(-1);
  return last !== undefined && last.seq <= share.shareFromSeq;
}

export function ownerOwnDeliveryAllowed(
  store: GrantStore,
  x: Omit<GrantEvalInput, "host_levels">,
  pinnedOwner: string | undefined,
): LegacyGate | undefined {
  if (!isPinnedOwnersOwn(x, pinnedOwner)) return undefined;
  const pin = pinnedOwner!.toLowerCase();
  if (x.restrictions?.allowed === false) return { allowed: false, why: "not_allowed" };
  const view = store.read();
  if (view.state === "missing") return { allowed: true, why: "no_grant_store" };
  if (view.state !== "ok" || !view.document || !view.effective)
    return { allowed: true, why: "owner_own" };
  if (view.document.owner_id.toLowerCase() !== pin) return undefined;
  return { allowed: true, why: "owner_own" };
}
