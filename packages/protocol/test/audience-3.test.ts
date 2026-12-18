// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { resolveAudience, type AudienceAttestation, type AudienceRow } from "../src/index.js";

const id = (n: number): string => `0193a5c2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const GROUP = id(10);
const MEMBER = id(20);
const at = "2026-11-18T10:00:00.000Z";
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
const groupRow: AudienceRow = {
  ...session,
  excluded: [],
  audience_id: id(30),
  kind: "group",
  conversation_id: GROUP,
  shown_name: "Friends of the project",
};
const friendsRow: AudienceRow = { ...session, excluded: [], audience_id: id(31), kind: "friends" };
const att = (o: Partial<AudienceAttestation> = {}): AudienceAttestation => ({
  sender_relation: "group_member",
  group_ask: { conversation_id: GROUP, sender_id: MEMBER, member_now: true },
  mentions_this_ai: true,
  default_responder: false,
  host: source.host,
  native_session_id: source.native_session_id,
  ...o,
});
const decide = (o: Partial<Parameters<typeof resolveAudience>[0]> = {}) =>
  resolveAudience({
    rows: [groupRow, friendsRow],
    sender: { id: MEMBER, type: "human" },
    conversation_id: GROUP,
    conversation_type: "group",
    project_dir: source.project_dir,
    attestation: att(),
    ...o,
  });

const FRIEND_ONLY = [friendsRow];
const friendAtt = (o: Partial<AudienceAttestation> = {}) =>
  att({ sender_relation: "friend", mentions_this_ai: false, default_responder: false, ...o });

describe("a friend in a group the owner did not open (friends row only)", () => {
  for (const [how, o] of [
    ["a message that names the AI", { mentions_this_ai: true }],
    ["a message to everyone (@all)", { mention_all: true }],
    ["a message that names nobody, the AI being the group's default", { default_responder: true }],
  ] as const)
    it(`${how}: admitted by the friends row`, () => {
      expect(decide({ rows: FRIEND_ONLY, attestation: friendAtt(o) })).toMatchObject({
        ok: true,
        row: { kind: "friends" },
      });
    });
  it("a group message that addresses nobody it can tell (no name, no @all, not the default AI): refused", () => {
    expect(decide({ rows: FRIEND_ONLY, attestation: friendAtt() })).toEqual({
      ok: false,
      reason: "refused",
    });
  });
  it("after the owner's Stop for this group: refused by name, by @all and as default AI alike", () => {
    for (const o of [
      { mentions_this_ai: true },
      { mention_all: true },
      { default_responder: true },
    ])
      expect(
        decide({ rows: FRIEND_ONLY, attestation: friendAtt({ ...o, group_stopped: true }) }),
      ).toEqual({ ok: false, reason: "refused" });
  });
  it("somebody the server does not call a friend: refused under the friends row, whatever the message", () => {
    for (const rel of ["group_member", "stranger"])
      for (const o of [
        { mentions_this_ai: true },
        { mention_all: true },
        { default_responder: true },
      ])
        expect(
          decide({ rows: FRIEND_ONLY, attestation: friendAtt({ ...o, sender_relation: rel }) }).ok,
        ).toBe(false);
  });
  it("an excluded friend: refused by @all too", () => {
    const row = { ...friendsRow, excluded: [{ actor_id: MEMBER, baoboo_id: "12345678" }] };
    expect(decide({ rows: [row], attestation: friendAtt({ mention_all: true }) })).toEqual({
      ok: false,
      reason: "refused",
    });
  });
});

describe("a group the owner opened (group row): name, @all, default AI", () => {
  for (const relation of ["friend", "group_member"] as const) {
    it(`${relation}: by name admitted, as default AI admitted`, () => {
      const a = (o: Partial<AudienceAttestation>) =>
        att({ sender_relation: relation, mentions_this_ai: false, default_responder: false, ...o });
      expect(decide({ attestation: a({ mentions_this_ai: true }) }).ok).toBe(true);
      expect(decide({ attestation: a({ default_responder: true }) }).ok).toBe(true);
      expect(decide({ attestation: a({}) }).ok).toBe(false);
    });
  }
  it("a member who is not a friend: @all admitted by the group row", () => {
    expect(
      decide({ attestation: att({ mentions_this_ai: false, mention_all: true }) }),
    ).toMatchObject({
      ok: true,
      row: { kind: "group" },
    });
    expect(
      decide({ rows: [groupRow], attestation: att({ mentions_this_ai: false, mention_all: true }) })
        .ok,
    ).toBe(true);
  });
  it("a friend in an opened group: @all admitted (the group row answers first)", () => {
    expect(
      decide({
        attestation: att({ sender_relation: "friend", mentions_this_ai: false, mention_all: true }),
      }).ok,
    ).toBe(true);
  });
});
