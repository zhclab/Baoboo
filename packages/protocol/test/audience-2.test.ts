// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { resolveAudience, type AudienceAttestation, type AudienceRow } from "../src/index.js";

const id = (n: number): string => `0193a5c2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const JOINER = id(20);
const BOT = id(21);
const DM = id(10);
const GROUP = id(11);
const at = "2026-11-23T10:00:00.000Z";
const source = { host: "claude-code", native_session_id: "sess-1", project_dir: "/p/x" } as const;
const session = {
  rev: 1,
  level: "ask",
  host: source.host,
  native_session_id: source.native_session_id,
  project_dir: source.project_dir,
  excluded: [],
  issued_at: at,
  issued_epoch: 1,
} as const;
const friendsRow: AudienceRow = { ...session, excluded: [], audience_id: id(31), kind: "friends" };
const groupRow: AudienceRow = {
  ...session,
  excluded: [],
  audience_id: id(30),
  kind: "group",
  conversation_id: GROUP,
  shown_name: "Project chat",
};
const att = (o: Partial<AudienceAttestation> = {}): AudienceAttestation => ({
  sender_relation: "friend",
  mentions_this_ai: false,
  default_responder: false,
  host: source.host,
  native_session_id: source.native_session_id,
  ...o,
});
const dm = (rows: AudienceRow[], a: AudienceAttestation) =>
  resolveAudience({
    rows,
    sender: { id: JOINER, type: "human" },
    conversation_id: DM,
    conversation_type: "dm",
    project_dir: source.project_dir,
    attestation: a,
  });

describe("a link joiner in a direct chat, under the friends row the share's Allow signed", () => {
  it("setting on (nothing said): admitted by the friends row from the first message", () => {
    expect(dm([friendsRow], att())).toMatchObject({ ok: true, row: { kind: "friends" } });
  });
  it("setting off: the friends row does not speak for them (no_row), so the owner's first-grant window decides", () => {
    expect(dm([friendsRow], att({ link_confirm_each: true }))).toEqual({
      ok: false,
      reason: "no_row",
    });
  });
  it("a person the owner removed (excluded on the row) stays refused, on or off", () => {
    const out = { ...friendsRow, excluded: [{ actor_id: JOINER, baoboo_id: "123 456 789" }] };
    expect(dm([out], att())).toEqual({ ok: false, reason: "refused" });
    expect(dm([out], att({ link_confirm_each: true }))).toEqual({ ok: false, reason: "refused" });
  });
  it("a setting said to be on with no signed row admits nobody (a forged or server-only 'on' is not authority)", () => {
    expect(dm([], att())).toEqual({ ok: false, reason: "no_row" });
    expect(dm([], att({ link_confirm_each: false }))).toEqual({ ok: false, reason: "no_row" });
  });
  it("a row of another session never admits, whatever the setting", () => {
    const other = { ...friendsRow, native_session_id: "sess-2" };
    expect(dm([other], att()).ok).toBe(false);
  });
});

describe("in a group the owner opened", () => {
  it("setting off: the group row still admits a member who names the AI (the owner opened that group)", () => {
    expect(
      resolveAudience({
        rows: [groupRow, friendsRow],
        sender: { id: JOINER, type: "human" },
        conversation_id: GROUP,
        conversation_type: "group",
        project_dir: source.project_dir,
        attestation: att({
          sender_relation: "group_member",
          group_ask: { conversation_id: GROUP, sender_id: JOINER, member_now: true },
          mentions_this_ai: true,
          link_confirm_each: true,
        }),
      }),
    ).toMatchObject({ ok: true, row: { kind: "group" } });
  });
});

describe("an AI that carries a link joiner (A5.4a)", () => {
  const carried = (o: Partial<AudienceAttestation>) =>
    resolveAudience({
      rows: [friendsRow],
      sender: { id: BOT, type: "agent" },
      origin_human_id: JOINER,
      conversation_id: DM,
      conversation_type: "dm",
      project_dir: source.project_dir,
      attestation: att({ sender_relation: "friend_agent", origin_relation: "friend", ...o }),
    });
  it("setting on: the carried person is admitted by the friends row", () => {
    expect(carried({})).toMatchObject({ ok: true, row: { kind: "friends" } });
  });
  it("setting off: refused (only the person's own Allow on the computer lets an AI carry them)", () => {
    expect(carried({ origin_link_confirm_each: true })).toEqual({ ok: false, reason: "refused" });
  });
});
