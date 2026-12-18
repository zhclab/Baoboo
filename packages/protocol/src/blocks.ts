// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ActorRefSchema,
  NextCursorSchema,
  PageQuerySchema,
  TimestampSchema,
  responseObject,
} from "./common.js";

export const BLOCK_LIST_MAX = 500;

export const BlockedEntrySchema = z.object({
  actor: ActorRefSchema,
  blocked_at: TimestampSchema,
});
export type BlockedEntry = z.infer<typeof BlockedEntrySchema>;

export const BlockListQuerySchema = PageQuerySchema;
export const BlockListResponseSchema = responseObject({
  blocks: z.array(BlockedEntrySchema).max(BLOCK_LIST_MAX),
  next_cursor: NextCursorSchema,
});
export type BlockListResponse = z.infer<typeof BlockListResponseSchema>;

export const BLOCK_LIST_ROUTES = {
  blocks_list: {
    method: "GET",
    path: "/v1/blocks",
    auth: "either",
    idempotent: "natural",
    section: "5.3",
    note: "The caller's own blocks, most recent first, one page at a time (limit, cursor -> next_cursor). Unblock with DELETE /v1/blocks/{actor_id}. Never says who blocked the caller.",
    query: BlockListQuerySchema,
    responses: { 200: BlockListResponseSchema },
    errors: [],
  },
} as const;
