// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { HeldRow } from "./bind-store.js";
import { MASKED_NOTICE_PREFIX } from "../tasks/secret-mask.js";
import { OWNER_TURN_LIMITS, type OwnerRow } from "@baoboo/protocol";
import { signedPermissionAllows } from "./owner-turn.js";
import { cutMasked } from "../api/outgoing.js";

export function heldCard(h: Pick<HeldRow, "kind" | "detail" | "file_path">): {
  tool_name: string;
  description: string;
  input_preview: string;
} {
  return {
    tool_name:
      h.kind === "file"
        ? "im_send_message(file)"
        : h.kind === "notice"
          ? h.detail.startsWith(MASKED_NOTICE_PREFIX)
            ? "answer_masked"
            : "discuss_only_tool_use"
          : "im_send_message",
    description:
      h.kind === "file"
        ? `Send a file from the shared conversation: ${h.file_path}`
        : h.kind === "notice"
          ? cutMasked(h.detail, 300)
          : "Send a reply that contains secret-like text",
    input_preview:
      h.kind === "file"
        ? `${h.file_path} (resolved path)`
        : h.kind === "notice"
          ? h.detail
          : `(${h.detail}; the text is not shown here)`,
  };
}

export function heldReleaseAllowed(o: {
  held: Pick<HeldRow, "kind" | "detail" | "file_path" | "conversation_id" | "created_at">;
  requestId: string;
  decision: string;
  signature: unknown;
  pinnedOwnerId: string | null;
  aiId: string;
  owner_rows: readonly OwnerRow[];
  owner_devices_off: readonly string[];
  now: number;
}): boolean {
  if (o.held.kind === "notice") return o.decision === "allow";
  const sig = o.signature as { signed_at?: unknown } | undefined;
  const signedAt = typeof sig?.signed_at === "string" ? Date.parse(sig.signed_at) : NaN;
  const heldAt = Date.parse(o.held.created_at);
  if (
    Number.isNaN(signedAt) ||
    Number.isNaN(heldAt) ||
    signedAt < heldAt - OWNER_TURN_LIMITS.future_skew_ms
  )
    return false;
  const card = heldCard(o.held);
  return signedPermissionAllows({
    pinnedOwnerId: o.pinnedOwnerId,
    aiId: o.aiId,
    conversationId: o.held.conversation_id,
    requestId: o.requestId,
    decision: o.decision,
    signature: o.signature,
    action: { toolName: card.tool_name, inputJson: card.input_preview, cwd: null },
    owner_rows: o.owner_rows,
    owner_devices_off: o.owner_devices_off,
    askedAt: Math.min(signedAt, o.now),
    now: o.now,
  });
}

export const UNSIGNED_HELD_ALLOW_NOTICE =
  "A held reply was not sent: that Allow was not signed by your Baoboo app. Ask your AI again and tap Allow in the app.";

export const LATE_HELD_ALLOW_NOTICE =
  "Your Allow came too late, so the held reply was not sent. Ask your AI again and tap Allow in the app.";

export const UNCHECKED_HELD_ALLOW_NOTICE =
  "Baoboo could not check your Allow in time, so the held reply was not sent. Ask your AI again.";

export const USED_HELD_ALLOW_NOTICE =
  "That Allow was already used, so the held reply was not sent again. Ask your AI again if you still need it.";

export const CHANGED_HELD_NOTICE =
  "The held item changed after you allowed it, so it was not sent. Ask your AI again.";

export function lateOrUnsigned(o: Parameters<typeof heldReleaseAllowed>[0]): "late" | "unsigned" {
  const sig = o.signature as { signed_at?: unknown } | undefined;
  const signedAt = typeof sig?.signed_at === "string" ? Date.parse(sig.signed_at) : NaN;
  if (Number.isNaN(signedAt) || o.now - signedAt <= OWNER_TURN_LIMITS.permission_answer_ms)
    return "unsigned";
  return heldReleaseAllowed({ ...o, now: signedAt }) ? "late" : "unsigned";
}

export { heldContentSha, heldContentShaFd, HeldContentChanged } from "./held-content.js";
