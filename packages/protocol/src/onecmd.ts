// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { PublicKeySchema } from "./auth.js";
import { IdSchema, TimestampSchema } from "./common.js";
import { visibleTextSchema } from "./names.js";

export const OnecmdNonceSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const OnecmdCueSchema = z.string().regex(/^[a-f0-9]{4}:[a-f0-9]{4}$/);
const commitment = z.string().regex(/^[a-f0-9]{64}$/);

export const OnecmdReservationSchema = z.strictObject({
  v: z.literal(1),
  actorId: IdSchema,
  deviceId: IdSchema,
  ownerActorId: IdSchema,
  nonce: OnecmdNonceSchema,
  expiresAt: TimestampSchema,
});
export type OnecmdReservation = z.infer<typeof OnecmdReservationSchema>;

export const ONECMD_TICKET_RE = /^ONE-(?:[0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{2}$/;
export const OnecmdTicketSchema = z.string().regex(ONECMD_TICKET_RE);

export const ONECMD_STOPS = [
  "owner_said_no",
  "no_conversation",
  "app_not_ready",
  "folder_home",
  "several_ais",
  "conversation_taken",
  "stopped",
] as const;
export const OnecmdStopSchema = z.enum(ONECMD_STOPS);
export type OnecmdStop = z.infer<typeof OnecmdStopSchema>;

export const OnecmdHostContextSchema = z.strictObject({
  reservation: OnecmdReservationSchema,
  owner: z.strictObject({
    id: IdSchema,
    display_name: z.string().min(1).max(128),
    handle: z.string().min(1).max(64),
  }),
});

export const OnecmdConversationLabelSchema = visibleTextSchema({ min: 1, max: 80 });
export const OnecmdFolderLabelSchema = visibleTextSchema({ min: 1, max: 128 }).refine(
  (s) => !s.includes("/") && !s.includes("\\") && s !== "." && s !== "..",
);

export const OnecmdAskHoldSchema = z.enum([
  "folder_not_listable",
  "name_not_supported",
  "project_not_readable",
  "protected_folder",
  "volume_not_measured",
  "project_gone",
  "closed_place_unchecked",
]);
export type OnecmdAskHold = z.infer<typeof OnecmdAskHoldSchema>;

export const OnecmdProposalSchema = z.strictObject({
  requestId: IdSchema,
  publicKey: PublicKeySchema,
  computerName: visibleTextSchema({ max: 64 }).transform((name) => name || "Unnamed computer"),
  host: z.enum(["claude-code", "claude-desktop"]),
  label: OnecmdConversationLabelSchema,
  folder: OnecmdFolderLabelSchema,
  permissionMode: z.string().min(1).max(32).nullable(),
  clientVersion: z.string().min(1).max(32),
  threadCommitment: commitment,
  askHold: OnecmdAskHoldSchema.optional(),
});
export type OnecmdProposal = z.infer<typeof OnecmdProposalSchema>;

export const OnecmdTargetSchema = z.strictObject({
  actorId: IdSchema,
  deviceId: IdSchema,
  requestId: IdSchema,
  threadCommitment: commitment,
});
export type OnecmdTarget = z.infer<typeof OnecmdTargetSchema>;

export const OnecmdStageResultSchema = OnecmdTargetSchema.extend({
  cueNonce: OnecmdNonceSchema,
  checkCode: OnecmdCueSchema,
  expiresAt: TimestampSchema,
});

export const OnecmdCommitSchema = OnecmdTargetSchema.extend({
  v: z.literal(1),
  bindingGeneration: IdSchema,
  boundAt: TimestampSchema,
  expiresAt: TimestampSchema,
  checkCode: OnecmdCueSchema,
});
export type OnecmdCommit = z.infer<typeof OnecmdCommitSchema>;

export const OnecmdCancellationReceiptSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal("canceled"),
  actorId: IdSchema,
  deviceId: IdSchema,
  requestId: IdSchema,
  expiresAt: TimestampSchema,
});
export type OnecmdCancellationReceipt = z.infer<typeof OnecmdCancellationReceiptSchema>;

export const onecmdTarget = (r: OnecmdReservation, p: OnecmdProposal): OnecmdTarget => ({
  actorId: r.actorId,
  deviceId: r.deviceId,
  requestId: p.requestId,
  threadCommitment: p.threadCommitment,
});

export const sameOnecmdTarget = (a: OnecmdTarget, b: OnecmdTarget): boolean =>
  a.actorId === b.actorId &&
  a.deviceId === b.deviceId &&
  a.requestId === b.requestId &&
  a.threadCommitment === b.threadCommitment;

export function onecmdReserveMessage(ticket: string, publicKey: string): string {
  return JSON.stringify([
    "baoboo/onecmd/reserve/v1",
    OnecmdTicketSchema.parse(ticket),
    PublicKeySchema.parse(publicKey),
  ]);
}

export function onecmdStopMessage(ticket: string, publicKey: string, stop: OnecmdStop): string {
  return JSON.stringify([
    "baoboo/onecmd/stop/v1",
    OnecmdTicketSchema.parse(ticket),
    PublicKeySchema.parse(publicKey),
    OnecmdStopSchema.parse(stop),
  ]);
}

export function onecmdStageMessage(r: OnecmdReservation, p: OnecmdProposal): string {
  return JSON.stringify([
    "baoboo/onecmd/stage/v2",
    OnecmdReservationSchema.parse(r),
    OnecmdProposalSchema.parse(p),
  ]);
}

export function onecmdStatusMessage(target: OnecmdTarget): string {
  return JSON.stringify(["baoboo/onecmd/read-commit/v1", OnecmdTargetSchema.parse(target)]);
}

export function onecmdAdoptedMessage(target: OnecmdTarget): string {
  return JSON.stringify(["baoboo/onecmd/adopted/v1", OnecmdTargetSchema.parse(target)]);
}

export async function onecmdCue(r: OnecmdReservation, p: OnecmdProposal, nonce: string) {
  const payload = JSON.stringify([
    "baoboo/onecmd/display/v2",
    onecmdStageMessage(r, p),
    OnecmdNonceSchema.parse(nonce),
  ]);
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload)),
  );
  const short = Array.from(hash.subarray(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
  return short.slice(0, 4) + ":" + short.slice(4, 8);
}
