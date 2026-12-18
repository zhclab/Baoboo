// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import type { AudienceAttestation } from "@baoboo/protocol";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { addressedToMe } from "../src/session-bind/dispatcher.js";
import { attestationFor } from "../src/session-bind/grants-audience.js";
import { evaluateGrant } from "../src/session-bind/grants-eval.js";
import { proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const GROUP = uuidv7();
let rig: GrantRig;
let store: GrantStore;
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());

const shareWithFriends = async (): Promise<void> => {
  const proposal = proposeAudiences(store.read(), rig.inst, { friends: true })!;
  const r = await approveProposal({
    store,
    proposal,
    channel: rig.channel,
    deviceKey: rig.device,
    keyDir: rig.keyDir,
    hints: rig.hints,
  });
  expect(r.result).toBe("allowed");
};
const friendIn = (o: Partial<AudienceAttestation>): AudienceAttestation => ({
  sender_relation: "friend",
  mentions_this_ai: false,
  default_responder: false,
  host: "claude-code",
  native_session_id: rig.inst.source!.native_session_id,
  ...o,
});
const inGroup = (id: string, a: AudienceAttestation) =>
  evaluateGrant(store, {
    sender: { id, type: "human" },
    conversation_id: GROUP,
    conversation_type: "group",
    project_dir: rig.project,
    host_levels: ALL_SUPPORTED,
    audience: a,
  });
const ALL = { mentions_this_ai: false, mention_all: true, default_responder: false } as const;
const NOBODY = { mentions_this_ai: false, default_responder: false } as const;
const DEFAULT_AI = { mentions_this_ai: false, default_responder: true } as const;
const NAMED = { mentions_this_ai: true, default_responder: false } as const;

describe("who reaches a shared AI in a group", () => {
  it("a friend allowed by Baoboo ID: by name, by @all, and as the group's default AI (the person row takes no mention)", async () => {
    await shareWithFriends();
    const ann = person("Ann", "12345678");
    expect(await rig.add([ann], { store })).toBe("allowed");
    for (const m of [NAMED, ALL, DEFAULT_AI])
      expect(inGroup(ann.actor_id, friendIn(m)), JSON.stringify(m)).toMatchObject({ ok: true });
  });

  it("a friend let in by Share this session (the friends row): the same three ways", async () => {
    await shareWithFriends();
    const bo = uuidv7();
    for (const m of [NAMED, ALL, DEFAULT_AI])
      expect(inGroup(bo, friendIn(m)), JSON.stringify(m)).toMatchObject({ ok: true });
  });

  it("the friends row still refuses: a message that addresses nobody, a stopped group, and anyone not a friend", async () => {
    await shareWithFriends();
    const bo = uuidv7();
    expect(inGroup(bo, friendIn(NOBODY)).ok).toBe(false);
    for (const m of [NAMED, ALL, DEFAULT_AI]) {
      expect(inGroup(bo, friendIn({ ...m, group_stopped: true })).ok, JSON.stringify(m)).toBe(
        false,
      );
      for (const rel of ["group_member", "stranger"])
        expect(inGroup(bo, friendIn({ ...m, sender_relation: rel })).ok, rel).toBe(false);
    }
  });

  it("Only people I confirm ends the friends row: a friend it let in is refused by name, @all and as default AI", async () => {
    await shareWithFriends();
    const bo = uuidv7();
    expect(inGroup(bo, friendIn(ALL)).ok).toBe(true);
    for (const r of store.read().effective!.audiences)
      expect(
        store.narrow(
          rig.device,
          { kind: "audience_off", audience_id: r.audience_id },
          { via: "command", surface: "none" },
        ).ok,
      ).toBe(true);
    for (const m of [NAMED, ALL, DEFAULT_AI])
      expect(inGroup(bo, friendIn(m)).ok, JSON.stringify(m)).toBe(false);
  });

  it("this computer tells the rows about @all from the message, and only from the message", () => {
    const base = {
      aiId: "AI-1",
      relation: "friend",
      mentions: [] as string[],
      wakeReason: "mention",
      host: "claude-code",
      nativeSessionId: "s",
    };
    expect(attestationFor({ ...base, mentionAll: true }).mention_all).toBe(true);
    expect(attestationFor({ ...base, mentionAll: false }).mention_all).toBeUndefined();
    expect(
      attestationFor({ ...base, mentionAll: true, wakeReason: "default_responder" })
        .default_responder,
    ).toBe(false);
  });

  it("this computer forwards an @all message in a group, and a default AI's wake", () => {
    const wake = { reason: "mention", addressed: false } as const;
    expect(
      addressedToMe(
        wake,
        { mentions: [] as string[], mention_all: true, reply_to: null },
        "aria",
        "group",
      ),
    ).toBe(true);
    expect(
      addressedToMe(
        { reason: "default_responder" },
        { mentions: [] as string[], mention_all: false, reply_to: null },
        "aria",
        "group",
      ),
    ).toBe(true);
  });
});
