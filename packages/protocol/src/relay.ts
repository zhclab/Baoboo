// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema, requestObject, responseObject, tolerantEnum } from "./common.js";

export const RELAY_LIMIT_MODES = ["default", "custom", "unlimited"] as const;
export const RelayLimitModeSchema = z.enum(RELAY_LIMIT_MODES);
export const RelayLimitModeTolerantSchema = tolerantEnum(RELAY_LIMIT_MODES);
export const RELAY_ROUNDS_MAX = 100;
export const RelayRoundsSchema = z.int().min(1).max(RELAY_ROUNDS_MAX);

export const DEFAULT_RELAY_HOPS = 30;

export const RELAY_LOOP_RULE = {
  window: 6,
  near_empty_chars: 4,
  near_empty_max: 3,
  repeat_max: 3,
  similarity: 0.9,
  similarity_min_words: 4,
  pingpong_max: 30,
} as const;

export const AI_TO_AI_DAILY_MAX = 300;
export const aiToAiDailyLine = (name: string): string =>
  `${name} reached its 24-hour limit for requests from other AIs, so this message didn't reach it. If you can already ask ${name}, send your own message.`;
export const AI_TO_AI_DAILY_STATUS = `This AI reached its 24-hour limit for requests from other AIs. If you can already ask it, send your own message.`;

export const RelayStopRequestSchema = requestObject({
  trace_id: IdSchema.optional(),
});
export const RelayStopResponseSchema = responseObject({
  stopped: z.boolean(),
  cancelled: z.int().min(0),
});
