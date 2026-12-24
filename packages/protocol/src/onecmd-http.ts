// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { DeviceSchema, PublicKeySchema, SignatureSchema } from "./auth.js";
import { IdSchema, TimestampSchema } from "./common.js";
import { visibleTextSchema } from "./names.js";
import {
  OnecmdAskHoldSchema,
  OnecmdCancellationReceiptSchema,
  OnecmdCommitSchema,
  OnecmdConversationLabelSchema,
  OnecmdCueSchema,
  OnecmdFolderLabelSchema,
  OnecmdHostContextSchema,
  OnecmdNonceSchema,
  OnecmdProposalSchema,
  OnecmdReservationSchema,
  OnecmdStageResultSchema,
  OnecmdStopSchema,
  OnecmdTargetSchema,
  OnecmdTicketSchema,
} from "./onecmd.js";
import { defineRoute, type RouteDef } from "./route-def.js";
import { BindingModeSchema, BindingSchema } from "./session/binding.js";

const OnecmdPageSchema = z.strictObject({
  actorId: IdSchema,
  deviceId: IdSchema,
  pageProof: OnecmdNonceSchema,
});
const MintSchema = z.strictObject({
  ticket: z.strictObject({
    token: OnecmdTicketSchema,
    expiresAt: TimestampSchema,
  }),
  page: OnecmdPageSchema,
});
const canonical = (schema: z.ZodType<string>) =>
  z.string().refine((value) => {
    const parsed = schema.safeParse(value);
    return parsed.success && parsed.data === value;
  });
const CardSchema = z.strictObject({
  deviceId: IdSchema,
  requestId: IdSchema,
  computerName: canonical(visibleTextSchema({ min: 1, max: 64 })),
  checkCode: OnecmdCueSchema,
  host: z.enum(["claude-code", "claude-desktop"]),
  label: canonical(OnecmdConversationLabelSchema),
  folder: canonical(OnecmdFolderLabelSchema),
  mode: BindingModeSchema,
  expiresAt: TimestampSchema,
  askHold: OnecmdAskHoldSchema.optional(),
});
export const OnecmdProgressSchema = z.strictObject({
  state: z.enum(["waiting", "reserved", "ready"]),
  stop: OnecmdStopSchema.nullable(),
  expiresAt: TimestampSchema,
});
export type OnecmdProgress = z.infer<typeof OnecmdProgressSchema>;
export const OnecmdOwnerReceiptSchema = z
  .strictObject({
    device: DeviceSchema,
    binding: BindingSchema.extend({
      session_label: OnecmdConversationLabelSchema.nullable().optional(),
    }),
    commit: OnecmdCommitSchema,
  })
  .refine(({ binding }) => binding.bound && !binding.pending);
const CancelSchema = z.union([
  OnecmdCancellationReceiptSchema,
  z.strictObject({ kind: z.literal("committed"), receipt: OnecmdOwnerReceiptSchema }),
]);

const decision = OnecmdPageSchema.extend({ v: z.literal(1), requestId: IdSchema });
const section = "Owner ONECMD";
const ownerPost = { method: "POST", auth: "owner", idempotent: false, section } as const;
const reads = { ...ownerPost, idempotent: "natural" } as const;
const status = ["not_found"] as const;

export const ONECMD_OWNER_ROUTES = {
  onecmd_owner_available: defineRoute({
    method: "GET",
    path: "/v1/agents/onecmd/available",
    auth: "owner",
    idempotent: "natural",
    section,
    responses: { 200: z.strictObject({ available: z.literal(true) }) },
    errors: status,
  }),
  onecmd_owner_mint: defineRoute({
    ...ownerPost,
    path: "/v1/agents/onecmd/mint",
    body: z.strictObject({ v: z.literal(1), actorId: IdSchema }),
    responses: { 200: MintSchema },
    errors: [...status, "conflict"],
  }),
  onecmd_owner_preview: defineRoute({
    ...reads,
    path: "/v1/agents/onecmd/preview",
    body: OnecmdPageSchema.extend({ v: z.literal(1) }),
    responses: {
      200: z.strictObject({ card: CardSchema.nullable(), progress: OnecmdProgressSchema }),
    },
    errors: status,
  }),
  onecmd_owner_approve: defineRoute({
    ...ownerPost,
    path: "/v1/agents/onecmd/approve",
    body: decision,
    responses: { 200: OnecmdOwnerReceiptSchema },
    errors: [...status, "conflict"],
  }),
  onecmd_owner_approval_result: defineRoute({
    ...reads,
    path: "/v1/agents/onecmd/approval-result",
    body: decision,
    responses: { 200: z.strictObject({ receipt: OnecmdOwnerReceiptSchema.nullable() }) },
    errors: status,
  }),
  onecmd_owner_cancel: defineRoute({
    ...ownerPost,
    path: "/v1/agents/onecmd/cancel",
    body: decision,
    responses: { 200: CancelSchema },
    errors: status,
  }),
  onecmd_owner_leave: defineRoute({
    ...ownerPost,
    path: "/v1/agents/onecmd/leave",
    body: OnecmdPageSchema.extend({ v: z.literal(1) }),
    responses: { 200: z.strictObject({ canceled: z.literal(true) }) },
    errors: status,
  }),
  onecmd_owner_cancellation_result: defineRoute({
    ...reads,
    path: "/v1/agents/onecmd/cancellation-result",
    body: decision,
    responses: { 200: z.strictObject({ outcome: CancelSchema.nullable() }) },
    errors: status,
  }),
} as const satisfies Record<string, RouteDef>;

const computerPost = {
  method: "POST",
  auth: "none",
  idempotent: "natural",
  section: "Computer ONECMD",
} as const;
const ticketed = z.strictObject({
  v: z.literal(1),
  ticket: OnecmdTicketSchema,
  signature: SignatureSchema,
});
const keyed = ticketed.extend({ publicKey: PublicKeySchema });

export const ONECMD_COMPUTER_ROUTES = {
  onecmd_computer_reserve: defineRoute({
    ...computerPost,
    path: "/v1/agents/onecmd/computer/reserve",
    body: keyed,
    responses: { 200: OnecmdHostContextSchema },
    errors: status,
  }),
  onecmd_computer_stage: defineRoute({
    ...computerPost,
    path: "/v1/agents/onecmd/computer/stage",
    body: ticketed.extend({
      expected_owner_id: IdSchema,
      reservation: OnecmdReservationSchema,
      proposal: OnecmdProposalSchema,
    }),
    responses: { 200: OnecmdStageResultSchema },
    errors: [...status, "conflict", "forbidden"],
  }),
  onecmd_computer_result: defineRoute({
    ...computerPost,
    path: "/v1/agents/onecmd/computer/result",
    body: ticketed.extend({ target: OnecmdTargetSchema }),
    responses: {
      200: z.union([
        z.strictObject({ state: z.enum(["waiting", "canceled"]) }),
        z.strictObject({ state: z.literal("shared"), commit: OnecmdCommitSchema }),
      ]),
    },
    errors: status,
  }),
  onecmd_computer_adopted: defineRoute({
    ...computerPost,
    path: "/v1/agents/onecmd/computer/adopted",
    body: ticketed.extend({ target: OnecmdTargetSchema }),
    responses: { 200: z.strictObject({ ok: z.literal(true) }) },
    errors: status,
  }),
  onecmd_computer_stop: defineRoute({
    ...computerPost,
    path: "/v1/agents/onecmd/computer/stop",
    body: keyed.extend({ stop: OnecmdStopSchema }),
    responses: { 200: z.strictObject({ ok: z.literal(true) }) },
    errors: status,
  }),
} as const satisfies Record<string, RouteDef>;
