// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ActorRefSchema, IdSchema } from "./common.js";

export const AVATAR_LIMITS = {
  max_edge_px: 512,
  min_edge_px: 64,
  max_bytes: 1024 * 1024,
  mimes: ["image/webp", "image/jpeg", "image/png"],
} as const;

export const AvatarUploadPurposeSchema = z.literal("avatar");

export const SetAvatarRequestSchema = z.object({ v: z.literal(1).default(1), file_id: IdSchema });
export const AvatarResponseSchema = z.object({ v: z.literal(1), actor: ActorRefSchema });

export const UI2_ROUTES = {
  avatar_get: "/v1/avatars/:fileId",
  avatar_set: "/v1/avatars/actor/:actorId",
  push_config: "/v1/push/config",
  push_subscribe: "/v1/push/subscription",
  push_unsubscribe: "/v1/push/unsubscribe",
  push_settings: "/v1/push/settings",
  push_devices: "/v1/push/devices",
  push_devices_remove: "/v1/push/devices/remove",
} as const;

export const PushConfigResponseSchema = z.object({
  v: z.literal(1),
  enabled: z.boolean(),
  vapid_public_key: z.string().nullable(),
  show_previews: z.boolean(),
  web_push_here: z.boolean().optional(),
});
export type PushConfigResponse = z.infer<typeof PushConfigResponseSchema>;

export const PushSubscribeRequestSchema = z.object({
  v: z.literal(1).default(1),
  endpoint: z.url().max(2048),
  keys: z.object({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(256) }),
  expiration_time: z.number().int().nullable().optional(),
});
export type PushSubscribeRequest = z.infer<typeof PushSubscribeRequestSchema>;

export const PushUnsubscribeRequestSchema = z.object({
  v: z.literal(1).default(1),
  endpoint: z.url().max(2048),
});

export const PushDeviceRegisterRequestSchema = z.object({
  v: z.literal(1).default(1),
  platform: z.enum(["ios", "android"]),
  token: z.string().min(16).max(4096),
  app_version: z.string().max(40).optional(),
});
export type PushDeviceRegisterRequest = z.infer<typeof PushDeviceRegisterRequestSchema>;

export const PushDeviceRemoveRequestSchema = z.object({
  v: z.literal(1).default(1),
  platform: z.enum(["ios", "android"]),
  token: z.string().min(16).max(4096),
});

export const PushSettingsRequestSchema = z.object({
  v: z.literal(1).default(1),
  show_previews: z.boolean(),
});
export const PushSettingsResponseSchema = z.object({ v: z.literal(1), show_previews: z.boolean() });

export const PushPayloadSchema = z.object({
  v: z.literal(1),
  kind: z.enum([
    "message",
    "friend_request",
    "permission",
    "owner_wait",
    "ai_link",
    "recalled",
    "friend_accepted",
    "invite_joined",
    "ask_failed",
  ]),
  title: z.string(),
  body: z.string().optional(),
  tag: z.string(),
  url: z.string(),
  quiet: z.boolean().optional(),
  badge: z.number().int().min(0).max(100000).optional(),
  closing: z.boolean().optional(),
  requestId: IdSchema.optional(),
});
export type PushPayload = z.infer<typeof PushPayloadSchema>;

export const WebPushPayloadSchema = PushPayloadSchema.extend({ actorId: IdSchema });
export type WebPushPayload = z.infer<typeof WebPushPayloadSchema>;
