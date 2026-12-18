// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  ActorRefSchema,
  ClientMsgIdSchema,
  IdSchema,
  LIMITS,
  NonNegIntSchema,
  SeqPageQuerySchema,
  SeqSchema,
  TimestampSchema,
  tolerantEnum,
  cpString,
  requestObject,
  responseObject,
  codepointLength,
  utf8ByteLength,
  parseBaobooId,
} from "./common.js";
import { AttachmentSchema } from "./files.js";
import { OriginRelationTolerantSchema } from "./origin.js";
import { OriginWithRiskSchema, ShieldSchema } from "./p1/shield.js";
import {
  PermissionDecisionTolerantSchema,
  PermissionReasonTolerantSchema,
  PermissionScopeTolerantSchema,
  PermissionStateTolerantSchema,
} from "./permissions.js";
import { WakeOutcomeSchema } from "./wakes.js";
import { WorkKindSchema, WorkKindTolerantSchema, checkWorkKind } from "./work-kind.js";
import { NoticeScopeSchema } from "./delivery/scope.js";
import { MessageDeliveriesFieldSchema, SendAskRefusalSchema } from "./delivery/schemas.js";
import { fallbackGraphemes, graphemeLength } from "./text.js";


export const MESSAGE_TYPES = ["text", "image", "video", "file", "meme", "card", "system"] as const;
export const MessageTypeSchema = z.enum(MESSAGE_TYPES);
export type MessageType = z.infer<typeof MessageTypeSchema>;

export function isP0MessageType(type: string): type is MessageType {
  return (MESSAGE_TYPES as readonly string[]).includes(type);
}


export const SYSTEM_EVENTS = [
  "member_joined",
  "member_left",
  "member_removed",
  "group_renamed",
  "friend_added",
  "ai_paused",
  "ai_resumed",
  "group_dissolved",
  "relay_paused",
  "relay_stopped",
  "edited_after_start",
  "owner_changed",
  "group_back_ask",
  "group_back_ok",
] as const;
export const SystemEventSchema = z.enum(SYSTEM_EVENTS);
export type SystemEvent = z.infer<typeof SystemEventSchema>;

export const SystemMetadataSchema = z.object({
  schema: z.literal("baoboo/system@1"),
  event: tolerantEnum(SYSTEM_EVENTS),
  actor_id: IdSchema.optional(),
  by_actor_id: IdSchema.optional(),
  group_id: IdSchema.optional(),
});

export const STICKER_STATES = ["thinking", "working", "done", "error"] as const;
export const StickerStateSchema = z.enum(STICKER_STATES);
export type StickerState = z.infer<typeof StickerStateSchema>;

export const StatusStickerMetadataSchema = z.object({
  schema: z.literal("baoboo/status-sticker@1"),
  state: tolerantEnum(STICKER_STATES),
  pack: z.string().min(1),
});

export const PokeMetadataSchema = z.object({
  schema: z.literal("baoboo/poke@1"),
  poker_actor_id: IdSchema,
  target_actor_id: IdSchema,
  nudge_id: IdSchema,
});

export const ContactCardMetadataSchema = z.object({
  schema: z.literal("baoboo/contact-card@1"),
  actor_id: IdSchema,
  handle: z.string().min(1),
  display_name: z.string(),
  actor_type: z.string(),
  avatar_file_id: IdSchema.nullable(),
  bio: z.string().nullable().optional(),
  actions: z.array(z.string()),
});

export const PermissionRequestCardMetadataSchema = z.object({
  schema: z.literal("baoboo/permission-request@1"),
  request_id: IdSchema,
  state: PermissionStateTolerantSchema,
  wake_id: IdSchema.nullable(),
  triggered_by: z.object({
    id: IdSchema,
    handle: z.string(),
    relation: OriginRelationTolerantSchema,
  }),
  conversation_id: IdSchema,
  tool_name: z.string(),
  description: z.string(),
  input_preview: z.string(),
  paths: z.array(z.string()),
  reason: PermissionReasonTolerantSchema,
  expires_at: TimestampSchema,
  decision: PermissionDecisionTolerantSchema.nullable(),
  scope: PermissionScopeTolerantSchema.nullable(),
  owner_signed: z.boolean().optional(),
  needs_signature: z.boolean().optional(),
  ended: z.literal("not_needed").optional(),
  cwd: z.string().optional(),
});

export const HOP_LIMIT_REASONS = ["hop_limit", "trace_budget"] as const;
export const HOP_LIMIT_STATES = ["pending", "continued", "dismissed"] as const;
export const HopLimitMetadataSchema = z.object({
  schema: z.literal("baoboo/hop-limit@1"),
  trace_id: IdSchema,
  reason: tolerantEnum(HOP_LIMIT_REASONS),
  limit: NonNegIntSchema,
  blocked_message_id: IdSchema,
  state: tolerantEnum(HOP_LIMIT_STATES),
  resolved_by: IdSchema.nullable(),
});

export const METADATA_SCHEMAS = {
  "baoboo/system@1": { type: "system", schema: SystemMetadataSchema },
  "baoboo/poke@1": { type: "system", schema: PokeMetadataSchema },
  "baoboo/status-sticker@1": { type: "meme", schema: StatusStickerMetadataSchema },
  "baoboo/contact-card@1": { type: "card", schema: ContactCardMetadataSchema },
  "baoboo/permission-request@1": { type: "card", schema: PermissionRequestCardMetadataSchema },
  "baoboo/hop-limit@1": { type: "card", schema: HopLimitMetadataSchema },
} as const satisfies Record<string, { type: MessageType; schema: z.ZodType }>;

export type KnownMetadataSchemaName = keyof typeof METADATA_SCHEMAS;
export const KNOWN_METADATA_SCHEMA_NAMES = Object.keys(
  METADATA_SCHEMAS,
) as KnownMetadataSchemaName[];

export type KnownMetadata =
  | z.infer<typeof SystemMetadataSchema>
  | z.infer<typeof PokeMetadataSchema>
  | z.infer<typeof StatusStickerMetadataSchema>
  | z.infer<typeof ContactCardMetadataSchema>
  | z.infer<typeof PermissionRequestCardMetadataSchema>
  | z.infer<typeof HopLimitMetadataSchema>;

export function isKnownMetadataSchema(name: string): name is KnownMetadataSchemaName {
  return Object.hasOwn(METADATA_SCHEMAS, name);
}

export const MessageMetadataSchema = z
  .looseObject({ schema: z.string().min(1).optional() })
  .superRefine((md, ctx) => {
    if (utf8ByteLength(JSON.stringify(md)) > LIMITS.metadata_max_bytes) {
      ctx.addIssue({ code: "custom", message: "metadata exceeds 64 KB" });
      return;
    }
    if (md.schema === undefined) {
      if (Object.keys(md).length > 0) {
        ctx.addIssue({
          code: "custom",
          message: "non-empty metadata requires `schema`",
          path: ["schema"],
        });
      }
      return;
    }
    if (isKnownMetadataSchema(md.schema)) {
      const r = METADATA_SCHEMAS[md.schema].schema.safeParse(md);
      if (!r.success) {
        for (const issue of r.error.issues) {
          ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
        }
      }
    }
  });
export type MessageMetadata = z.infer<typeof MessageMetadataSchema>;

export function parseKnownMetadata(metadata: unknown): KnownMetadata | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const name = (metadata as { schema?: unknown }).schema;
  if (typeof name !== "string" || !isKnownMetadataSchema(name)) return null;
  const r = METADATA_SCHEMAS[name].schema.safeParse(metadata);
  return r.success ? (r.data as KnownMetadata) : null;
}


export function countGraphemes(s: string): number {
  return graphemeLength(s);
}

export function countGraphemesApprox(s: string): number {
  let n = 0;
  for (const _ of fallbackGraphemes(s)) n++; // eslint-disable-line @typescript-eslint/no-unused-vars
  return n;
}

export const EmojiSchema = z
  .string()
  .refine(
    (s) =>
      s.length > 0 &&
      utf8ByteLength(s) <= LIMITS.reaction_emoji_max_bytes &&
      countGraphemes(s) === 1,
    "expected a single emoji of at most 16 bytes",
  );

export const ReactionSummarySchema = z.object({
  emoji: z.string().min(1),
  actor_ids: z.array(IdSchema),
});
export type ReactionSummary = z.infer<typeof ReactionSummarySchema>;

const contentSchema = cpString({ max: LIMITS.content_max_codepoints });


const messageShape = {
  v: z.literal(1),
  id: IdSchema,
  conversation_id: IdSchema,
  seq: SeqSchema,
  client_msg_id: ClientMsgIdSchema,
  sender: ActorRefSchema,
  content: contentSchema.nullable(),
  metadata: MessageMetadataSchema,
  attachments: z.array(AttachmentSchema).max(LIMITS.attachments_max),
  mentions: z.array(IdSchema).max(LIMITS.mentions_max),
  mention_all: z.boolean(),
  reply_to: IdSchema.nullable(),
  reply_to_edited_after: z.boolean().optional(),
  trace_id: IdSchema.nullable(),
  hop_count: NonNegIntSchema,
  work_kind: WorkKindTolerantSchema.nullable().optional(),
  origin: OriginWithRiskSchema.nullable().optional(),
  reactions: z.array(ReactionSummarySchema).max(LIMITS.reaction_distinct_emoji_max),
  injection_score: z.number().nullable(),
  shield: ShieldSchema.nullable().optional(),
  created_at: TimestampSchema,
  edited_at: TimestampSchema.nullable(),
  revoked_at: TimestampSchema.nullable(),
  deliveries: MessageDeliveriesFieldSchema.shape.deliveries,
};

function metadataMatchesType(type: MessageType) {
  return (msg: { metadata: { schema?: string | undefined } }, ctx: z.RefinementCtx) => {
    const name = msg.metadata.schema;
    if (name !== undefined && isKnownMetadataSchema(name) && METADATA_SCHEMAS[name].type !== type) {
      ctx.addIssue({
        code: "custom",
        message: `metadata schema ${name} belongs to type ${METADATA_SCHEMAS[name].type}, not ${type}`,
        path: ["metadata", "schema"],
      });
    }
  };
}

function variant<T extends MessageType>(type: T) {
  return z
    .object({ ...messageShape, type: z.literal(type) })
    .superRefine(metadataMatchesType(type));
}

export const TextMessageSchema = variant("text");
export const ImageMessageSchema = variant("image");
export const VideoMessageSchema = variant("video");
export const FileMessageSchema = variant("file");
export const MemeMessageSchema = variant("meme");
export const CardMessageSchema = variant("card");
export const SystemMessageSchema = variant("system");

export const KnownMessageSchema = z.discriminatedUnion("type", [
  TextMessageSchema,
  ImageMessageSchema,
  VideoMessageSchema,
  FileMessageSchema,
  MemeMessageSchema,
  CardMessageSchema,
  SystemMessageSchema,
]);
export type KnownMessage = z.infer<typeof KnownMessageSchema>;

export const UnknownTypeMessageSchema = z.object({
  ...messageShape,
  type: z.string().refine((t) => !isP0MessageType(t), "known message type"),
});
export type UnknownTypeMessage = z.infer<typeof UnknownTypeMessageSchema>;

export const MessageSchema = z.union([KnownMessageSchema, UnknownTypeMessageSchema]);
export type Message = z.infer<typeof MessageSchema>;

export const UNAVAILABLE_MESSAGE_TYPE = "unavailable";

export const UnavailableMessageSchema = z
  .object({
    v: messageShape.v,
    id: messageShape.id,
    conversation_id: messageShape.conversation_id,
    seq: messageShape.seq,
    sender: messageShape.sender,
    created_at: messageShape.created_at,
    client_msg_id: messageShape.client_msg_id.optional().catch(undefined),
    edited_at: messageShape.edited_at.catch(null),
    revoked_at: messageShape.revoked_at.catch(null),
  })
  .transform((m) => ({
    ...m,
    client_msg_id: m.client_msg_id ?? m.id,
    type: UNAVAILABLE_MESSAGE_TYPE,
    content: null,
    metadata: {},
    attachments: [],
    mentions: [],
    mention_all: false,
    reply_to: null,
    trace_id: null,
    hop_count: 0,
    origin: null,
    reactions: [],
    injection_score: null,
  }));

export const ReadMessageSchema = MessageSchema.or(UnavailableMessageSchema).transform(
  (message): Message => message,
);

export function isKnownMessage(m: Message): m is KnownMessage {
  return isP0MessageType(m.type);
}

export function isTombstone(m: { revoked_at: string | null }): boolean {
  return m.revoked_at !== null;
}

export const TombstoneMessageSchema = MessageSchema.refine(
  (m) =>
    m.revoked_at !== null &&
    m.content === null &&
    m.attachments.length === 0 &&
    m.mentions.length === 0 &&
    m.reactions.length === 0 &&
    Object.keys(m.metadata).length === 0 &&
    m.reply_to === null,
  "not a tombstone",
);

export function makeTombstone<M extends Message>(message: M, revokedAt: string): M {
  return {
    ...message,
    content: null,
    metadata: {},
    attachments: [],
    mentions: [],
    mention_all: false,
    reply_to: null,
    origin: null,
    reactions: [],
    injection_score: null,
    edited_at: null,
    revoked_at: revokedAt,
  };
}

export const MessageForModelSchema = z.object({
  id: IdSchema,
  conversation_id: IdSchema,
  seq: SeqSchema,
  sender: ActorRefSchema.pick({ id: true, handle: true, type: true }),
  type: z.string(),
  reply_to: IdSchema.nullable(),
  mentions: z.array(IdSchema),
  mention_all: z.boolean(),
  work_kind: WorkKindTolerantSchema.nullable().optional(),
  origin: OriginWithRiskSchema.nullable().optional(),
  shield: ShieldSchema.nullable().optional(),
  deliveries: MessageDeliveriesFieldSchema.shape.deliveries,
  created_at: TimestampSchema,
  edited_at: TimestampSchema.nullable(),
  revoked_at: TimestampSchema.nullable(),
  text_for_model: z.string(),
});
export type MessageForModel = z.infer<typeof MessageForModelSchema>;

export function messageForModel(m: Message, text: string): MessageForModel {
  return {
    id: m.id,
    conversation_id: m.conversation_id,
    seq: m.seq,
    sender: { id: m.sender.id, handle: m.sender.handle, type: m.sender.type },
    type: m.type,
    reply_to: m.reply_to,
    mentions: m.mentions,
    mention_all: m.mention_all,
    ...(m.work_kind !== undefined ? { work_kind: m.work_kind } : {}),
    ...(m.origin !== undefined ? { origin: m.origin } : {}),
    ...(m.shield !== undefined ? { shield: m.shield } : {}),
    ...(m.deliveries !== undefined ? { deliveries: m.deliveries } : {}),
    created_at: m.created_at,
    edited_at: m.edited_at,
    revoked_at: m.revoked_at,
    text_for_model: text,
  };
}


export const ContactCardSendMetadataSchema = z.object({
  schema: z.literal("baoboo/contact-card@1"),
  actor_id: IdSchema,
});
export type ContactCardSendMetadata = z.infer<typeof ContactCardSendMetadataSchema>;

export function fillContactCardPointer(metadata: unknown): unknown {
  if (typeof metadata !== "object" || metadata === null) return metadata;
  if ((metadata as { schema?: unknown }).schema !== "baoboo/contact-card@1") return metadata;
  return {
    handle: "x",
    display_name: "",
    actor_type: "human",
    avatar_file_id: null,
    actions: [],
    schema: "baoboo/contact-card@1",
    actor_id: (metadata as { actor_id?: unknown }).actor_id,
  };
}

export const SendMetadataSchema = z.preprocess(fillContactCardPointer, MessageMetadataSchema);

export function findOversizeSendPayload(body: unknown): "content" | "metadata" | null {
  if (typeof body !== "object" || body === null) return null;
  const { content, metadata } = body as { content?: unknown; metadata?: unknown };
  if (typeof content === "string" && codepointLength(content) > LIMITS.content_max_codepoints)
    return "content";
  if (
    metadata !== undefined &&
    metadata !== null &&
    utf8ByteLength(JSON.stringify(metadata)) > LIMITS.metadata_max_bytes
  )
    return "metadata";
  return null;
}

export const MentionRefSchema = z
  .string()
  .refine(
    (v) => IdSchema.safeParse(v).success || parseBaobooId(v.replace(/^@/, "")) !== null,
    "expected an actor id or a Baoboo ID",
  );

export const SendMessageRequestSchema = requestObject({
  client_msg_id: ClientMsgIdSchema,
  type: z.string().min(1).default("text"),
  content: contentSchema.nullable().optional(),
  metadata: SendMetadataSchema.default({}),
  file_ids: z.array(IdSchema).max(LIMITS.attachments_max).default([]),
  mentions: z.array(MentionRefSchema).max(LIMITS.mentions_max).default([]),
  mention_all: z.boolean().default(false),
  reply_to: IdSchema.nullable().optional(),
  wake_id: IdSchema.optional(),
  work_kind: WorkKindSchema.optional(),
  origin_scope: NoticeScopeSchema.optional(),
}).superRefine((req, ctx) => {
  const refused = checkWorkKind(req);
  if (refused) ctx.addIssue({ code: "custom", message: refused, path: ["work_kind"] });
  if (
    req.type === "text" &&
    (req.content === undefined || req.content === null || req.content === "")
  ) {
    ctx.addIssue({ code: "custom", message: "text messages need content", path: ["content"] });
  }
  if (
    (req.type === "image" || req.type === "video" || req.type === "file") &&
    req.file_ids.length === 0
  ) {
    ctx.addIssue({
      code: "custom",
      message: `${req.type} messages need file_ids`,
      path: ["file_ids"],
    });
  }
});
export type SendMessageRequest = z.input<typeof SendMessageRequestSchema>;
export type SendMessageRequestParsed = z.output<typeof SendMessageRequestSchema>;

export const SendMessageResponseSchema = responseObject({
  message: ReadMessageSchema,
  wakes: z.array(
    WakeOutcomeSchema.extend({ ask: SendAskRefusalSchema.optional().catch(undefined) }),
  ),
  work_kind_ignored: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .optional(),
});
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

export const ListMessagesQuerySchema = SeqPageQuerySchema;
export const ListMessagesResponseSchema = responseObject({
  messages: z
    .array(ReadMessageSchema.optional().catch(undefined))
    .transform((rows) => rows.filter((row) => row !== undefined)),
  has_more: z.boolean(),
});
export const MessageResponseSchema = responseObject({ message: ReadMessageSchema });
export const WithdrawResponseSchema = responseObject({ withdrawn: z.int().min(0) });

export const EditMessageRequestSchema = requestObject({
  content: cpString({ min: 1, max: LIMITS.content_max_codepoints }),
});
export const AddReactionRequestSchema = requestObject({ emoji: EmojiSchema });
export const RemoveReactionQuerySchema = z.object({ emoji: EmojiSchema });

export function canEditAt(createdAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(createdAt) <= LIMITS.edit_window_ms;
}
export function canSenderRevokeAt(createdAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(createdAt) <= LIMITS.revoke_window_ms;
}
