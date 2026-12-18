// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, TimestampSchema } from "../common.js";
import {
  GrantDocumentSchema,
  GrantProjectDirSchema,
  GRANT_STORE_STATES,
  type Grant,
} from "./grant.js";
import { chosenGrantRow } from "./grant-scope.js";
import {
  BudgetPresetSchema,
  GrantLevelSchema,
  HostLevelsSchema,
  gateLevel,
  lowerBudget,
  lowerLevel,
  type BudgetPreset,
  type GrantLevel,
} from "./levels.js";

export const GRANT_ERROR_CODES = [
  "invalid_grant_context",
  "grant_store_unavailable",
  "sharing_stopped",
  "no_grant",
  "origin_human_required",
  "scope_mismatch",
  "grant_expired",
  "grant_not_yet_valid",
  "not_allowed",
  "level_unsupported",
  "revocation_invalid",
  "revocation_widening",
  "bad_signature",
  "unknown_signer",
  "unsupported_version",
  "permission_changed",
] as const;
export const GrantErrorCodeSchema = z.enum(GRANT_ERROR_CODES);
export type GrantErrorCode = z.infer<typeof GrantErrorCodeSchema>;

export const GrantDecisionContextSchema = z.strictObject({
  document: GrantDocumentSchema,
  store_state: z.enum(GRANT_STORE_STATES),
  sharing: z.boolean(),
  sender: z.strictObject({ id: IdSchema, type: z.enum(["human", "agent"]) }),
  origin_human_id: IdSchema.optional(),
  conversation_id: IdSchema,
  conversation_type: z.enum(["dm", "group"]),
  project_dir: GrantProjectDirSchema,
  now: TimestampSchema,
  host_levels: HostLevelsSchema,
  restrictions: z
    .strictObject({
      allowed: z.boolean().optional(),
      level: GrantLevelSchema.optional(),
      budget: BudgetPresetSchema.optional(),
      tool_network: z.boolean().optional(),
    })
    .optional(),
});

export type EffectiveGrantResult =
  | { ok: false; reason: GrantErrorCode }
  | {
      ok: true;
      level: GrantLevel;
      budget: BudgetPreset;
      tool_network: boolean;
      grant_ids: string[];
      charged_actors: string[];
    };

export function grantRowFor<G extends GrantRowShape = Grant>(
  grants: readonly G[],
  x: { grantee: string; conversation_id: string; project_dir: string; now: number },
): { ok: true; grant: G } | { ok: false; reason: GrantErrorCode } {
  const g = chosenGrantRow(
    grants.filter((g) => g.grantee === x.grantee),
    x.conversation_id,
    (g) => g.conversation_id,
  );
  if (!g) return { ok: false, reason: "no_grant" };
  if (g.project_dir !== x.project_dir) return { ok: false, reason: "scope_mismatch" };
  if (Date.parse(g.issued_at) > x.now) return { ok: false, reason: "grant_not_yet_valid" };
  if (g.expires_at && Date.parse(g.expires_at) <= x.now)
    return { ok: false, reason: "grant_expired" };
  return { ok: true, grant: g };
}

export type GrantRowShape = Pick<
  Grant,
  "grantee" | "conversation_id" | "project_dir" | "issued_at" | "expires_at"
>;

export { audienceFallbackApplies, computerConfirmFacts } from "./grant-scope.js";

export function resolveEffectiveGrant(raw: unknown): EffectiveGrantResult {
  const parsed = GrantDecisionContextSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid_grant_context" };
  const x = parsed.data;
  const refuse = (reason: GrantErrorCode): EffectiveGrantResult => ({ ok: false, reason });
  if (x.store_state !== "ok") return refuse("grant_store_unavailable");
  if (!x.sharing) return refuse("sharing_stopped");
  if (x.restrictions?.allowed === false) return refuse("not_allowed");
  if (x.document.source && x.document.source.project_dir !== x.project_dir)
    return refuse("scope_mismatch");
  const now = Date.parse(x.now);
  if (Date.parse(x.document.issued_at) > now) return refuse("grant_not_yet_valid");
  const actors = [x.sender.id];
  if (x.sender.type === "agent") {
    if (!x.origin_human_id) return refuse("origin_human_required");
    actors.push(x.origin_human_id);
  }
  const applicable: Grant[] = [];
  for (const actor of new Set(actors)) {
    const r = grantRowFor(x.document.grants, {
      grantee: actor,
      conversation_id: x.conversation_id,
      project_dir: x.project_dir,
      now,
    });
    if (!r.ok) return refuse(r.reason);
    applicable.push(r.grant);
  }
  let level: GrantLevel = "codrive";
  let budget: BudgetPreset = "heavy";
  let network = true;
  for (const g of applicable) {
    const scopeLevel =
      x.conversation_type === "group" && !g.conversation_id
        ? lowerLevel(g.level, "sandbox")
        : g.level;
    level = lowerLevel(level, scopeLevel);
    budget = lowerBudget(budget, g.budget);
    network &&= g.tool_network;
  }
  if (x.sender.type === "agent") level = lowerLevel(level, "sandbox");
  if (x.restrictions?.level) level = lowerLevel(level, x.restrictions.level);
  if (x.restrictions?.budget) budget = lowerBudget(budget, x.restrictions.budget);
  network = level === "sandbox" && network && x.restrictions?.tool_network !== false;
  if (level === "codrive" && !x.document.source) return refuse("level_unsupported");
  if (!gateLevel(level, x.host_levels).ok) return refuse("level_unsupported");
  return {
    ok: true,
    level,
    budget,
    tool_network: network,
    grant_ids: applicable.map((g) => g.grant_id),
    charged_actors: [...new Set(actors)],
  };
}

export const ChatOnlyContextSchema = z.strictObject({
  has_source: z.literal(false),
  has_project_dir: z.literal(false),
  sender: z.strictObject({ id: IdSchema, type: z.enum(["human", "agent"]) }),
  sender_friend_approved: z.boolean(),
  origin_human_id: IdSchema.optional(),
  origin_friend_approved: z.boolean().optional(),
  host_levels: HostLevelsSchema.optional(),
  restrictions: z
    .strictObject({ allowed: z.boolean().optional(), budget: BudgetPresetSchema.optional() })
    .optional(),
});

export function resolveChatOnlyPermission(raw: unknown): EffectiveGrantResult {
  const parsed = ChatOnlyContextSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid_grant_context" };
  const x = parsed.data;
  if (x.restrictions?.allowed === false || !x.sender_friend_approved)
    return { ok: false, reason: "not_allowed" };
  const actors = [x.sender.id];
  if (x.sender.type === "agent") {
    if (!x.origin_human_id) return { ok: false, reason: "origin_human_required" };
    if (x.origin_friend_approved !== true) return { ok: false, reason: "not_allowed" };
    actors.push(x.origin_human_id);
  }
  if (x.host_levels && !gateLevel("ask", x.host_levels).ok)
    return { ok: false, reason: "level_unsupported" };
  return {
    ok: true,
    level: "ask",
    budget: lowerBudget("standard", x.restrictions?.budget ?? "standard"),
    tool_network: false,
    grant_ids: [],
    charged_actors: [...new Set(actors)],
  };
}

export function groupContextVisible(x: {
  sender_id: string;
  owner_id: string;
  sender_has_applicable_grant: boolean;
}): boolean {
  return x.sender_has_applicable_grant || x.sender_id === x.owner_id;
}

export function migrationGrantProposal(actorIds: readonly string[]) {
  return [...new Set(z.array(IdSchema).parse(actorIds))].sort().map((grantee) => ({
    grantee,
    level: "ask" as const,
    budget: "standard" as const,
    tool_network: false as const,
  }));
}
