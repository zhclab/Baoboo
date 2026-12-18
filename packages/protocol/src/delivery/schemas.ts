// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  IdSchema,
  NextCursorSchema,
  NonNegIntSchema,
  TimestampSchema,
  requestObject,
  responseObject,
  tolerantEnum,
} from "../common.js";
import { WAKE_RESULTS, WakeOutcomeSchema } from "../wakes.js";
import {
  CoarseDeliveryTolerantSchema,
  DELIVERY_WAKE_RESULTS,
  DeliveryReasonReaderSchema,
  DeliveryReasonSchema,
  DeliveryStateTolerantSchema,
  coarseDelivery,
  ON_COMPUTER_REASONS,
} from "./states.js";
import { NoticeScopeSchema, SentenceKeyReaderSchema, tolerantArray } from "./scope.js";


export const LAST_QUESTION_CHARS = 200;
export const LAST_QUESTION_WIRE_MAX = (LAST_QUESTION_CHARS + 1) * 2;

export const MessageDeliveryCoarseSchema = z.object({
  actor_id: IdSchema,
  coarse: CoarseDeliveryTolerantSchema,
});
export type MessageDeliveryCoarse = z.infer<typeof MessageDeliveryCoarseSchema>;

export const MessageDeliveryFullSchema = MessageDeliveryCoarseSchema.extend({
  state: DeliveryStateTolerantSchema,
  reason: DeliveryReasonReaderSchema,
  at: TimestampSchema,
  repeat_reason: z.string().min(1).max(40).optional(),
  resend_paused: z.literal(true).optional(),
  file_not_read: z.literal(true).optional(),
});
export type MessageDeliveryFull = z.infer<typeof MessageDeliveryFullSchema>;

export const MessageDeliverySchema = z.union([
  MessageDeliveryFullSchema,
  MessageDeliveryCoarseSchema,
]);
export type MessageDelivery = z.infer<typeof MessageDeliverySchema>;

export const MessageDeliveriesFieldSchema = z.object({
  deliveries: tolerantArray(MessageDeliverySchema).optional(),
});

export function toCoarseDelivery(d: MessageDeliveryFull): MessageDeliveryCoarse {
  return { actor_id: d.actor_id, coarse: coarseDelivery(d.state) };
}


export const DeliveryFullPayloadSchema = z.object({
  actor_id: IdSchema,
  conversation_id: IdSchema,
  message_id: IdSchema,
  wake_id: IdSchema,
  delivery: MessageDeliveryFullSchema,
});
export type DeliveryFullPayload = z.infer<typeof DeliveryFullPayloadSchema>;

export const DeliveryCoarsePayloadSchema = z.object({
  actor_id: IdSchema,
  conversation_id: IdSchema,
  message_id: IdSchema,
  coarse: CoarseDeliveryTolerantSchema,
});
export type DeliveryCoarsePayload = z.infer<typeof DeliveryCoarsePayloadSchema>;


export const SendDeliverySchema = z.object({
  state: DeliveryStateTolerantSchema,
  reason: DeliveryReasonReaderSchema,
  sentence_key: SentenceKeyReaderSchema,
});
export type SendDelivery = z.infer<typeof SendDeliverySchema>;

export const SendAskRefusalSchema = z.object({
  reason: z.string().max(64),
  hint: z
    .object({
      text: z.string().max(500),
      action: z.string().max(64),
      retry_at: TimestampSchema.optional(),
    })
    .optional(),
});
export type SendAskRefusal = z.infer<typeof SendAskRefusalSchema>;

export const WakeOutcomeWithDeliverySchema = WakeOutcomeSchema.extend({
  result: tolerantEnum([...WAKE_RESULTS, ...DELIVERY_WAKE_RESULTS]),
  outcome: tolerantEnum([...WAKE_RESULTS, ...DELIVERY_WAKE_RESULTS]).optional(),
  delivery: SendDeliverySchema.optional().catch(undefined),
  ask: SendAskRefusalSchema.optional().catch(undefined),
});
export type WakeOutcomeWithDelivery = z.infer<typeof WakeOutcomeWithDeliverySchema>;


export const HEADLESS_READINESS = [
  "ok",
  "unchecked_version",
  "missing",
  "signed_out",
  "unknown",
  "model_unavailable",
  "needs_fix",
] as const;
export const PROGRAM_KINDS = ["service", "terminal"] as const;

export const ReadinessSchema = z.object({
  receivers: z.object({
    live: NonNegIntSchema,
    headless: tolerantEnum(HEADLESS_READINESS),
    headless_reason: DeliveryReasonSchema.unwrap().optional().catch(undefined),
  }),
  program: tolerantEnum(PROGRAM_KINDS),
  service_installed: z.boolean(),
  version: z.string().max(40),
});
export type Readiness = z.infer<typeof ReadinessSchema>;

export const ReadinessFrameSchema = z.object({
  t: z.literal("readiness"),
  v: z.literal(1).default(1),
  actor_id: IdSchema,
  readiness: ReadinessSchema,
});
export type ReadinessFrame = z.infer<typeof ReadinessFrameSchema>;

export function readinessVerdict(
  r: Readiness | null | undefined,
): "ready" | "no_receiver" | "cannot_tell" {
  if (!r) return "cannot_tell";
  if (r.receivers.live > 0 || r.receivers.headless === "ok") return "ready";
  if (r.receivers.headless === "unknown") return "cannot_tell";
  return "no_receiver";
}

export function heldForVersion(readiness: readonly (Readiness | null | undefined)[]): boolean {
  return (
    readiness.length > 0 && readiness.every((r) => r?.receivers.headless === "unchecked_version")
  );
}


export const DELIVERY_NOTICE_PAGE_DEFAULT = 20;
export const DELIVERY_NOTICE_PAGE_MAX = 100;

export const DeliveryNoticeSchema = z.object({
  id: IdSchema,
  message_id: IdSchema,
  conversation_id: IdSchema,
  wake_id: IdSchema,
  target_actor_id: IdSchema,
  state: DeliveryStateTolerantSchema,
  reason: DeliveryReasonReaderSchema,
  sentence_key: SentenceKeyReaderSchema,
  root_trace_id: IdSchema.nullable(),
  created_at: TimestampSchema,
  resendable: z.boolean().optional(),
  repeat_reason: z.string().min(1).max(40).optional(),
  resend_paused: z.literal(true).optional(),
});
export type DeliveryNotice = z.infer<typeof DeliveryNoticeSchema>;

export const DeliveryNoticeListQuerySchema = z.object({
  scope: NoticeScopeSchema,
  after: IdSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(DELIVERY_NOTICE_PAGE_MAX)
    .default(DELIVERY_NOTICE_PAGE_DEFAULT),
});
export const DeliveryNoticeListResponseSchema = responseObject({
  notices: tolerantArray(DeliveryNoticeSchema),
  next_cursor: NextCursorSchema,
});

export const DeliveryAckRequestSchema = requestObject({
  scope: NoticeScopeSchema,
  up_to: IdSchema,
});
export const DeliveryAckResponseSchema = responseObject({ acked: NonNegIntSchema });


export const ResendRequestSchema = requestObject({ actor_id: IdSchema });
export const ResendResponseSchema = responseObject({ wake: WakeOutcomeWithDeliverySchema });

export const WAKE_PINNED = "wake_pinned" as const;
export const RESEND_REFUSALS = [
  "resend_not_allowed",
  "resend_limit",
  "refusal_repeats",
  "resend_paused",
  "resend_answered",
  "resend_not_in_chat",
] as const;
export const WakePinnedDetailsSchema = z.object({ reason: z.literal(WAKE_PINNED) });


export const HAND_OFF_LANES = ["live", "channel", "headless", "app"] as const;
export const WAKE_REPORT_KINDS = ["sub_reason", "head", "hand_off", "release"] as const;

export const WakeReportRequestSchema = z.discriminatedUnion("kind", [
  requestObject({ kind: z.literal("sub_reason"), sub_reason: z.enum(ON_COMPUTER_REASONS) }),
  requestObject({ kind: z.literal("head") }),
  requestObject({ kind: z.literal("hand_off"), lane: z.enum(HAND_OFF_LANES) }),
  requestObject({ kind: z.literal("release"), reason: z.string().regex(/^[a-z0-9_]{1,40}$/) }),
]);
export type WakeReportRequest = z.infer<typeof WakeReportRequestSchema>;

export const WAKE_REPORT_RESULTS = ["accepted", "canceled", "ended", "put_back"] as const;
export const WakeReportResponseSchema = responseObject({
  result: tolerantEnum(WAKE_REPORT_RESULTS),
  rule: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .optional()
    .catch(undefined),
  state: DeliveryStateTolerantSchema,
});
export type WakeReportResponse = z.infer<typeof WakeReportResponseSchema>;


export const PROGRAM_STATES = [
  "service",
  "terminal",
  "not_running",
  "not_installed",
  "cannot_tell",
] as const;
export const CAN_ANSWER_STATES = [
  "ready",
  "no_receiver",
  "signed_out",
  "unchecked_version",
  "cannot_tell",
  "offline",
  "needs_fix",
] as const;
export const AGENT_DELIVERY_WAITING_ITEMS_MAX = 20;
export const AGENT_DELIVERY_RECENT_MAX = 10;
export const AGENT_DELIVERY_RUNNING_MAX = 10;
const AskerSchema = z.object({ id: IdSchema, name: z.string().max(200) });

export const AgentDeliveryResponseSchema = responseObject({
  program: z.object({
    state: tolerantEnum(PROGRAM_STATES),
    since: TimestampSchema.nullable(),
  }),
  can_answer: z.object({
    state: tolerantEnum(CAN_ANSWER_STATES),
    reason: DeliveryReasonSchema.unwrap().optional().catch(undefined),
  }),
  agent_state: z
    .object({ killed: z.boolean(), killed_at: TimestampSchema.nullable() })
    .optional()
    .catch(undefined),
  waiting: z.object({
    count: NonNegIntSchema,
    oldest_at: TimestampSchema.nullable(),
    items: tolerantArray(
      z.object({
        conversation_id: IdSchema,
        message_id: IdSchema,
        state: DeliveryStateTolerantSchema,
        since: TimestampSchema,
        asker: AskerSchema.nullable().optional().catch(null),
      }),
    ).transform((xs) => xs.slice(0, AGENT_DELIVERY_WAITING_ITEMS_MAX)),
  }),
  recent: tolerantArray(
    z.object({
      conversation_id: IdSchema,
      message_id: IdSchema,
      asker: AskerSchema.nullable().optional().catch(null),
      state: DeliveryStateTolerantSchema,
      reason: DeliveryReasonReaderSchema,
      at: TimestampSchema,
      asked_at: TimestampSchema.optional().catch(undefined),
    }),
  )
    .transform((xs) => xs.slice(0, AGENT_DELIVERY_RECENT_MAX))
    .optional()
    .catch(undefined),
  running: tolerantArray(
    z.object({
      conversation_id: IdSchema,
      message_id: IdSchema,
      asker: AskerSchema.nullable().optional().catch(null),
      state: DeliveryStateTolerantSchema,
      since: TimestampSchema,
      asked_at: TimestampSchema.optional().catch(undefined),
    }),
  )
    .transform((xs) => xs.slice(0, AGENT_DELIVERY_RUNNING_MAX))
    .optional()
    .catch(undefined),
  last_problem: z
    .object({
      state: DeliveryStateTolerantSchema,
      reason: DeliveryReasonReaderSchema,
      at: TimestampSchema,
      conversation_id: IdSchema,
      resets_at: TimestampSchema.nullable().optional().catch(null),
      question: z.string().max(LAST_QUESTION_WIRE_MAX).nullable().optional().catch(null),
    })
    .nullable()
    .optional()
    .catch(null),
});
export type AgentDeliveryResponse = z.infer<typeof AgentDeliveryResponseSchema>;
