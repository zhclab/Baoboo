// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ErrorBodySchema } from "./errors.js";
import { CapabilitySchema } from "./capabilities.js";
import { DELIVERY_CAPABILITY } from "./delivery/scope.js";
import { DurableEventSchema, EphemeralEventSchema } from "./events.js";
import {
  IdSchema,
  NonNegIntSchema,
  ResponseVersion,
  TimestampSchema,
  tolerantEnum,
} from "./common.js";


const frameV = z.literal(1).default(1);

export const RunInstanceSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const HelloClientInfoSchema = z.object({
  name: z.string().min(1),
  version: z.string(),
  platform: z.string().optional(),
  role: tolerantEnum(["engine", "tool"]).optional(),
  instance: RunInstanceSchema.optional(),
});
export const INSTANCE_HEADER = "baoboo-instance";

export const HelloFrameSchema = z.object({
  t: z.literal("hello"),
  v: frameV,
  token: z.string().optional(),
  device_id: IdSchema,
  last_inbox_seq: NonNegIntSchema,
  client: HelloClientInfoSchema,
  capabilities: z.array(CapabilitySchema).default([]),
});
export type HelloFrame = z.infer<typeof HelloFrameSchema>;

export const AckFrameSchema = z.object({
  t: z.literal("ack"),
  v: frameV,
  inbox_seq: NonNegIntSchema,
});
export const PingFrameSchema = z.object({
  t: z.literal("ping"),
  v: frameV,
  ts: z.int().min(0),
  visible: z.boolean().optional(),
});
export const AuthFrameSchema = z.object({
  t: z.literal("auth"),
  v: frameV,
  token: z.string().optional(),
});

export const ClientFrameSchema = z.discriminatedUnion("t", [
  HelloFrameSchema,
  AckFrameSchema,
  PingFrameSchema,
  AuthFrameSchema,
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;


export const RESUME_MODES = ["replay", "full_sync_required"] as const;

export const HelloOkFrameSchema = z.object({
  t: z.literal("hello_ok"),
  v: ResponseVersion,
  actor_id: IdSchema,
  device_id: IdSchema,
  server_time: TimestampSchema,
  heartbeat_interval_ms: z.int().min(1),
  resume: z.object({ mode: tolerantEnum(RESUME_MODES), head_inbox_seq: NonNegIntSchema }),
  server_capabilities: z.array(CapabilitySchema),
  limits: z.object({
    max_frame_bytes: z.int().min(1),
    max_unacked_events: z.int().min(1),
  }),
  terms_notice_until: TimestampSchema.optional(),
  build_id: z.string().max(64).optional(),
});
export type HelloOkFrame = z.infer<typeof HelloOkFrameSchema>;

export const ReplayEndFrameSchema = z.object({
  t: z.literal("replay_end"),
  v: frameV,
  head_inbox_seq: NonNegIntSchema.optional(),
});
export const PongFrameSchema = z.object({ t: z.literal("pong"), v: frameV, ts: z.int().min(0) });
export const AuthOkFrameSchema = z.object({
  t: z.literal("auth_ok"),
  v: frameV,
  expires_at: TimestampSchema,
});
export const ErrorFrameSchema = z.object({
  t: z.literal("error"),
  v: ResponseVersion,
  error: ErrorBodySchema,
});

export const ServerFrameSchema = z.union([
  HelloOkFrameSchema,
  ReplayEndFrameSchema,
  PongFrameSchema,
  AuthOkFrameSchema,
  ErrorFrameSchema,
  DurableEventSchema,
  EphemeralEventSchema,
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;


export const CLOSE_CODES = {
  server_restart: 1001,
  bad_frame: 4400,
  bad_token: 4401,
  revoked: 4403,
  timeout: 4408,
  replaced: 4409,
  duplicate_device: 4410,
  terms_pending: 4411,
  upgrade_required: 4426,
  slow_consumer: 4429,
  server_error: 4500,
} as const;
export type CloseCode = (typeof CLOSE_CODES)[keyof typeof CLOSE_CODES];

export type CloseAction =
  | "reconnect_backoff"
  | "reconnect"
  | "fix_then_reconnect"
  | "refresh_token_then_reconnect"
  | "stop_and_notify_user"
  | "stop"
  | "upgrade";

export const CLOSE_CODE_ACTIONS = {
  1001: "reconnect_backoff",
  4400: "fix_then_reconnect",
  4401: "refresh_token_then_reconnect",
  4403: "stop_and_notify_user",
  4408: "reconnect",
  4409: "stop",
  4410: "reconnect_backoff",
  4411: "stop",
  4426: "upgrade",
  4429: "reconnect_backoff",
  4500: "reconnect_backoff",
} as const satisfies Record<CloseCode, CloseAction>;

export function isCloseCode(code: number): code is CloseCode {
  return Object.hasOwn(CLOSE_CODE_ACTIONS, code);
}

export function shouldAutoReconnect(code: number): boolean {
  if (!isCloseCode(code)) return true;
  const a = CLOSE_CODE_ACTIONS[code];
  return a !== "stop" && a !== "stop_and_notify_user" && a !== "upgrade";
}

export function serverSupportsDelivery(serverCapabilities: readonly string[]): boolean {
  return serverCapabilities.includes(DELIVERY_CAPABILITY);
}

export function connectionRoleOf(client: {
  role?: string | undefined;
}): "engine" | "tool" | "cannot_tell" {
  return client.role === "engine" || client.role === "tool" ? client.role : "cannot_tell";
}
