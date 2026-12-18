// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, ROUTES, SeqSchema, TimestampSchema } from "@baoboo/protocol";

export const EventFrameSchema = z.object({
  t: z.literal("event"),
  inbox_seq: SeqSchema,
  type: z.string(),
  created_at: TimestampSchema,
  conversation_id: IdSchema.optional(),
  payload: z.record(z.string(), z.unknown()),
});
export type EventFrame = z.infer<typeof EventFrameSchema>;

export const EphemeralFrameSchema = z.object({
  t: z.literal("ephemeral"),
  type: z.string(),
  created_at: TimestampSchema.optional(),
  conversation_id: IdSchema.optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type EphemeralFrame = z.infer<typeof EphemeralFrameSchema>;

export const SyncResponseSchema = z.object({
  events: z.array(EventFrameSchema.omit({ t: true })),
  head_inbox_seq: z.int().min(0),
  has_more: z.boolean().default(false),
  full_sync_required: z.boolean().default(false),
  scanned_inbox_seq: z.int().min(0).optional(),
});

export const SnapshotSchema = ROUTES.sync_snapshot.responses[200];
