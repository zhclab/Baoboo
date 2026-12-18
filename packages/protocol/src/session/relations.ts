// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ORIGIN_RELATIONS } from "../origin.js";
import { tolerantEnum } from "../common.js";

export const SENDER_RELATIONS = [...ORIGIN_RELATIONS, "friend_agent", "group_member"] as const;
export const SenderRelationSchema = z.enum(SENDER_RELATIONS);
export const SenderRelationTolerantSchema = tolerantEnum(SENDER_RELATIONS);
export type SenderRelation = z.infer<typeof SenderRelationSchema>;

export const ORIGIN_HUMAN_RELATIONS = ["owner", "friend", "friend_agent_owner"] as const;
export const OriginHumanRelationSchema = z.enum(ORIGIN_HUMAN_RELATIONS);
export type OriginHumanRelation = z.infer<typeof OriginHumanRelationSchema>;
export const CLAIM_ORIGIN_RELATIONS = [...ORIGIN_HUMAN_RELATIONS, "group_member"] as const;
export type ClaimOriginRelation = (typeof CLAIM_ORIGIN_RELATIONS)[number];
export const OriginHumanRelationTolerantSchema = tolerantEnum(CLAIM_ORIGIN_RELATIONS);
