// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, SeqSchema, TimestampSchema } from "../common.js";
import { BindingSchema } from "./binding.js";
import { SignedRosterSchema } from "./roster.js";
import { SESSION_CAPABILITY } from "./constants.js";

export const SESSION_EVENT_TYPES = [
  "agent.binding.updated",
  "agent.roster.updated",
  "agent.updated",
] as const;

export const AgentUpdatedPayloadSchema = z.object({
  actor_id: IdSchema,
  display_name: z.string(),
  bio: z.string(),
  avatar_file_id: IdSchema.nullable(),
  settings: z.record(z.string(), z.unknown()),
});
export type AgentUpdatedPayload = z.infer<typeof AgentUpdatedPayloadSchema>;

export const AgentBindingUpdatedPayloadSchema = z.object({
  actor_id: IdSchema,
  binding: BindingSchema,
});
export const AgentBindingUpdatedEventSchema = z.object({
  t: z.literal("event"),
  v: z.literal(1),
  inbox_seq: SeqSchema,
  type: z.literal("agent.binding.updated"),
  created_at: TimestampSchema,
  payload: AgentBindingUpdatedPayloadSchema,
});

export function sessionRequiredCapability(eventType: string): typeof SESSION_CAPABILITY | null {
  return (SESSION_EVENT_TYPES as readonly string[]).includes(eventType) ? SESSION_CAPABILITY : null;
}

export const AgentRosterUpdatedPayloadSchema = z.object({
  actor_id: IdSchema,
  roster: SignedRosterSchema.nullable(),
});
export const AgentRosterUpdatedEventSchema = z.object({
  t: z.literal("event"),
  v: z.literal(1),
  inbox_seq: SeqSchema,
  type: z.literal("agent.roster.updated"),
  created_at: TimestampSchema,
  payload: AgentRosterUpdatedPayloadSchema,
});
