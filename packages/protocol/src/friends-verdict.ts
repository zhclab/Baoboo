// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema } from "./common.js";
import { defineRoute } from "./route-def.js";

export const FRIENDS_VERDICT_CODES = [
  "not_shared",
  "no_computer",
  "codex",
  "owner_terms",
  "stopped",
  "only_me",
  "paused_all",
  "update",
  "computer_off",
  "sign_in",
  "cannot",
  "checking",
  "friends_window",
  "confirm_each",
  "chosen",
  "nobody",
  "ready",
] as const;
export const FriendsVerdictCodeSchema = z.enum(FRIENDS_VERDICT_CODES);
export type FriendsVerdictCode = z.infer<typeof FriendsVerdictCodeSchema>;

export const FRIENDS_VERDICT_DECIDES = [
  "friends_choice",
  "computer_confirms",
  "ask_setting",
] as const;

export const FriendsVerdictSchema = z.object({
  v: z.literal(1),
  ai_id: IdSchema,
  can_ask: z.enum(["yes", "no", "unknown"]),
  ready_for_friends: z.boolean().optional(),
  can_request_approval: z.boolean().optional(),
  code: FriendsVerdictCodeSchema,
  decides: z.enum(FRIENDS_VERDICT_DECIDES),
  mode: z.enum(["friends", "everyone", "chosen", "nobody"]).nullable(),
  reason: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .nullable(),
  computer: z
    .object({ id: IdSchema, name: z.string(), platform: z.string().max(40).nullish() })
    .nullable(),
  waiting: z
    .array(
      z.object({
        id: IdSchema,
        name: z.string(),
        handle: z.string().nullish(),
        kind: z.enum(["group_member", "ai_friend", "person"]).optional(),
      }),
    )
    .max(20),
  waiting_count: z.number().int().nonnegative(),
  link: z
    .object({
      holds_joiners: z.boolean(),
      needs_update: z.boolean(),
      current_holds: z.boolean().optional(),
      approval_needed: z.boolean().optional(),
      update_unknown: z.boolean().optional(),
      no_share: z.boolean().optional(),
      computer: z
        .object({ id: IdSchema, name: z.string(), platform: z.string().max(40).nullish() })
        .nullable()
        .optional(),
    })
    .nullable(),
});
export type FriendsVerdict = z.infer<typeof FriendsVerdictSchema>;

export const FRIENDS_VERDICT_ROUTES = {
  friends_verdict: defineRoute({
    method: "GET",
    path: "/v1/agents/{id}/friends-verdict",
    auth: "owner",
    idempotent: "natural",
    section: "friends verdict",
    note: "The owner's signed-in session only. Display only.",
    params: z.object({ id: IdSchema }),
    responses: { 200: FriendsVerdictSchema },
    errors: ["owner_only", "not_found"],
  }),
} as const;
