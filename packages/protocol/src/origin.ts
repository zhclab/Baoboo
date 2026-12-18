// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { tolerantEnum } from "./common.js";

export const ORIGIN_RELATIONS = [
  "owner",
  "owner_agent",
  "friend",
  "group_member",
  "stranger",
] as const;
export const OriginRelationSchema = z.enum(ORIGIN_RELATIONS);
export const OriginRelationTolerantSchema = tolerantEnum(ORIGIN_RELATIONS);
export type OriginRelation = z.infer<typeof OriginRelationSchema>;

export const CONVERSATION_TYPES = ["dm", "group"] as const;
export const ConversationTypeSchema = z.enum(CONVERSATION_TYPES);
export const ConversationTypeTolerantSchema = tolerantEnum(CONVERSATION_TYPES);
export type ConversationType = z.infer<typeof ConversationTypeSchema>;

export const OriginSchema = z.object({
  relation: OriginRelationTolerantSchema,
  trusted_instructions: z.boolean(),
  conversation_type: ConversationTypeTolerantSchema,
});
export type Origin = z.infer<typeof OriginSchema>;
