// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  AI_STATUS_DEVICE_PHASES,
  AI_STATUS_PHASES,
  AI_STATUS_DETAIL_MAX,
  AI_STATUS_REASONS,
  AI_STATUS_REASON_INFO,
  ActivityStatusSchema,
  AiStatusPayloadSchema,
  ConversationAiStatusResponseSchema,
  NEW_AI_STATUS_REASONS,
  PostWakeStatusRequestSchema,
  defaultAiStatusReasonText,
  isNewAiStatusReason,
} from "../src/index.js";
import { id } from "./fixtures.js";

const payload = (reason: string | null, phase = "working") => ({
  actor_id: id(1),
  conversation_id: id(2),
  message_id: id(3),
  wake_id: null,
  phase,
  reason,
  detail: null,
  at: "2026-11-15T10:00:00.000Z",
  state: "clear",
});

const DESIGN_10_1 = [
  "accepted",
  "background",
  "held",
  "held_expired",
  "held_declined",
  "source_switched",
  "registry_unavailable",
  "open_twice",
  "session_state_unknown",
  "source_conflict",
  "host_did_not_start",
  "host_config",
  "empty_result",
  "session_closed",
  "resume_overlap",
];
const DECIDED_SINCE: Record<string, string> = {
  host_version_unchecked: "This version of the AI's app hasn't been checked yet.",
  finished_result_unknown:
    "The AI stopped, and Baoboo can't tell whether it answered. The sender can ask again.",
  replied_background_work: "Replied; still finishing background work.",
  quiet_run:
    "The AI's app has been quiet for a few minutes. It may be stuck; Baoboo ends the run if it stays quiet.",
  turn_interrupted: "The answer was interrupted.",
  waiting_for_computer: "Waiting for the computer to apply this.",
  session_identity_unknown:
    "Baoboo can't yet tell which AI uses this conversation. Wait for it to check again.",
  checking_sharing: "Checking that this conversation is still shared before delivering.",
  cannot_check_sharing:
    "Can't check right now whether this conversation is still shared, so nothing was delivered.",
  host_unchecked: "This version of the AI's app hasn't been checked yet.",
  root_budget:
    "Not delivered: the AIs went back and forth for a while, so this reply was held. Send a message to continue.",
  format_not_measured:
    "The AI's app writes this conversation in a form that hasn't been checked yet, so nothing was delivered.",
  no_checkpoint: "The conversation could not be copied for this request, so nothing was run.",
  host_missing: "Baoboo can't find the AI's app on its computer.",
  key_login:
    "The AI's app uses a sign-in setting friends' requests can't use. Its owner can sign in to the app on that computer.",
  closed_no_finished_turn:
    "The conversation was closed before it finished an answer, so there is nothing to answer from yet.",
  from_last_finished_turn: "Answering from the last finished reply in the shared conversation.",
  read_only_copy: "Answering from a read-only copy, so nothing in the conversation changes.",
  own_use_only:
    "This AI is for its owner's use only for now. Asking again won't change that; ask someone else for an answer.",
  relay_origin_unknown:
    "Another AI sent this, and Baoboo couldn't tell whose request it carries, so it was not run.",
  own_not_passed:
    "This message was not passed to the AI. Check Baoboo on the AI's computer, then send it again.",
  own_restricted:
    "This message was held back by a setting on the AI's computer. Change the setting there, then send it again.",
  own_id_unconfirmed:
    "Baoboo could not verify the sender's Baoboo ID here, so this message was not passed on.",
  host_session_open:
    "This conversation is open in Codex. Close it so Baoboo can try while the request is still waiting.",
  host_app_open:
    "The AI can't answer while the Codex app is open on its computer. Ask again once it is closed.",
  host_next_update:
    "This setup doesn't support friends' questions in Codex. Ask someone else for an answer now.",
  level_not_available:
    "Not available yet: the level the owner chose isn't offered in this version. Only the owner can change it.",
  sender_burst:
    "This message is in the chat. The AI didn't get this question. Wait a minute or less before trying again.",
  sender_burst_wait: "Baoboo received this message. It may wait before reaching the AI.",
  sender_burst_hour:
    "This message is in the chat. The AI didn't get this question. Wait up to an hour before trying again.",
  owner_check_mode:
    "Waiting for the owner to check a setting on their computer. Nothing was passed on yet.",
};
const NAMES_CODEX_ON_PURPOSE = new Set(["host_session_open", "host_app_open", "host_next_update"]);

describe("new status reasons", () => {
  it("has every reason of design 10.1 the six decided since and the identity package's three, constant equal to value", () => {
    expect([...NEW_AI_STATUS_REASONS].sort()).toEqual(
      [...DESIGN_10_1, ...Object.keys(DECIDED_SINCE)].sort(),
    );
    for (const [k, v] of Object.entries(AI_STATUS_REASONS)) expect(v).toBe(k);
    for (const [k, text] of Object.entries(DECIDED_SINCE))
      expect(defaultAiStatusReasonText(k)).toBe(text);
  });
  it("every reason is a valid wire code with a plain text and valid device phases", () => {
    for (const r of NEW_AI_STATUS_REASONS) {
      const info = AI_STATUS_REASON_INFO[r];
      expect(r).toMatch(/^[a-z0-9_]{1,40}$/);
      expect(info.text.length).toBeGreaterThan(0);
      expect(info.text.length).toBeLessThanOrEqual(AI_STATUS_DETAIL_MAX);
      expect(info.text).not.toMatch(/\b(bind\w*|roster\w*|daemon\w*|wake\w*)\b/i);
      if (!NAMES_CODEX_ON_PURPOSE.has(r))
        expect(info.text).not.toMatch(/claude|codex|antigravity|chatgpt|openai|anthropic|\bagy\b/i);
      expect(info.text).not.toMatch(/_/);
      expect(info.phases.length).toBeGreaterThan(0);
      for (const p of info.phases) expect(AI_STATUS_PHASES).toContain(p);
      expect(isNewAiStatusReason(r)).toBe(true);
    }
    expect(AI_STATUS_REASON_INFO.source_switched.phases).toEqual(["waiting_approval"]);
    expect(defaultAiStatusReasonText("from_the_future")).toBeUndefined();
    expect(defaultAiStatusReasonText(null)).toBeUndefined();
    expect(isNewAiStatusReason("constructor")).toBe(false);
  });
  it("a device may post every reason with every one of its phases (none needs a server-only phase)", () => {
    for (const r of NEW_AI_STATUS_REASONS)
      for (const phase of AI_STATUS_REASON_INFO[r].phases) {
        expect(AI_STATUS_DEVICE_PHASES as readonly string[]).toContain(phase);
        expect(PostWakeStatusRequestSchema.safeParse({ v: 1, phase, reason: r }).success).toBe(
          true,
        );
      }
    expect(
      PostWakeStatusRequestSchema.safeParse({ v: 1, phase: "stopped", reason: "source_switched" })
        .success,
    ).toBe(false);
  });
  it("every text reads correctly for every member of the chat: no 'you', the owner named where the owner must act", () => {
    for (const r of NEW_AI_STATUS_REASONS)
      expect(AI_STATUS_REASON_INFO[r].text).not.toMatch(/\b(you|your|yours|yourself)\b/i);
    for (const r of ["held", "held_declined", "source_switched"] as const)
      expect(AI_STATUS_REASON_INFO[r].text).toMatch(/\bthe owner\b/i);
    expect(defaultAiStatusReasonText("held")).toBe("Waiting for the owner's OK on their computer.");
  });
});

describe("released clients parse payloads that carry reasons they do not know", () => {
  const reasons = [...NEW_AI_STATUS_REASONS, "zz_future_reason", "a"];
  it("status payload, conversation list and activity entry", () => {
    for (const r of reasons) {
      expect(AiStatusPayloadSchema.safeParse(payload(r)).success).toBe(true);
      expect(AiStatusPayloadSchema.parse(payload(r)).reason).toBe(r);
      expect(
        ActivityStatusSchema.safeParse({ phase: "working", reason: r, detail: null }).success,
      ).toBe(true);
    }
    const list = { v: 1, statuses: reasons.map((r) => payload(r)) };
    expect(ConversationAiStatusResponseSchema.safeParse(list).success).toBe(true);
    expect(AiStatusPayloadSchema.parse(payload("source_switched", "stopped_for_good")).phase).toBe(
      "unknown",
    );
  });
  it("a malformed reason is still refused, as before", () => {
    for (const bad of ["Bad Reason", "x".repeat(41), "", "has-dash"])
      expect(AiStatusPayloadSchema.safeParse(payload(bad)).success).toBe(false);
  });
});
