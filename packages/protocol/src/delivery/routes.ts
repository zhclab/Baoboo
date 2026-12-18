// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { IdSchema } from "../common.js";
import type { RouteDef } from "../http.js";
import { WithdrawResponseSchema } from "../messages.js";
import {
  AgentDeliveryResponseSchema,
  DeliveryAckRequestSchema,
  DeliveryAckResponseSchema,
  DeliveryNoticeListQuerySchema,
  DeliveryNoticeListResponseSchema,
  ResendRequestSchema,
  ResendResponseSchema,
  WakeReportRequestSchema,
  WakeReportResponseSchema,
} from "./schemas.js";

function defineRoute<const R extends RouteDef>(route: R): R {
  return route;
}

export const DELIVERY_ROUTES = {
  delivery_notices_list: defineRoute({
    method: "GET",
    path: "/v1/delivery-notices",
    auth: "agent",
    idempotent: "natural",
    section: "delivery notices",
    note: "Device token of the sending AI. Its unacknowledged notices, oldest first. Never starts a run.",
    query: DeliveryNoticeListQuerySchema,
    responses: { 200: DeliveryNoticeListResponseSchema },
    errors: [],
  }),
  delivery_notices_ack: defineRoute({
    method: "POST",
    path: "/v1/delivery-notices/ack",
    auth: "agent",
    idempotent: "natural",
    section: "delivery notices",
    note: "Acknowledges the caller's own notices up to `up_to`; another actor's id acknowledges nothing.",
    body: DeliveryAckRequestSchema,
    responses: { 200: DeliveryAckResponseSchema },
    errors: [],
  }),
  messages_resend: defineRoute({
    method: "POST",
    path: "/v1/messages/{id}/resend",
    auth: "either",
    idempotent: "key",
    section: "resend a message",
    note: "The message's sender (person session or that AI's device token) or the target AI's owner. Only when that AI's latest wake for the message is refused/no_receiver, refused/queue_full, not_delivered, expired or outcome_unknown, else 409 `conflict` with `details.reason` `resend_not_allowed`; at most 3 per message per AI (`resend_limit`). Full send-time admission: a step.",
    params: z.object({ id: IdSchema }),
    body: ResendRequestSchema,
    responses: { 200: ResendResponseSchema },
    errors: ["not_found", "forbidden", "conflict"],
  }),
  messages_withdraw: defineRoute({
    method: "POST",
    path: "/v1/messages/{id}/withdraw",
    auth: "either",
    idempotent: "natural",
    section: "withdraw a message",
    note: "Sender only. Ends the message's own waiting or running deliveries as `canceled/by_sender`; the message stays. 0 when nothing was open.",
    params: z.object({ id: IdSchema }),
    responses: { 200: WithdrawResponseSchema },
    errors: ["forbidden", "not_found"],
  }),
  wakes_report: defineRoute({
    method: "POST",
    path: "/v1/wakes/{id}/report",
    auth: "agent",
    idempotent: "natural",
    section: "report a wake",
    note: "Device token of the device that holds the claim. 404 for another AI's wake; 409 `conflict` with `details.reason` `wake_pinned` when the wake is pinned to another device, `wake_not_claimed` when this device does not hold it. A report after a server bound ended the wake is answered 200 `ended`, never reopens it. `POST /v1/wakes/{id}/status` stays for run phases.",
    params: z.object({ id: IdSchema }),
    body: WakeReportRequestSchema,
    responses: { 200: WakeReportResponseSchema },
    errors: ["not_found", "conflict"],
  }),
  agents_delivery_get: defineRoute({
    method: "GET",
    path: "/v1/agents/{id}/delivery",
    auth: "owner",
    idempotent: "natural",
    section: "an AI's delivery state",
    note: "The AI's owner only. Background program, whether it can answer now, and its messages waiting for its computer (at most 20, oldest first).",
    params: z.object({ id: IdSchema }),
    responses: { 200: AgentDeliveryResponseSchema },
    errors: ["not_found", "owner_only"],
  }),
} as const;
