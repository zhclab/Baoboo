// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import type { AudienceAttestation } from "@baoboo/protocol";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { attestationFor } from "../src/session-bind/grants-audience.js";
import { evaluateGrant, type GrantEvalInput } from "../src/session-bind/grants-eval.js";
import { proposeAddAtAsk, proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const GROUP = uuidv7();
const OTHER_GROUP = uuidv7();
const DM = uuidv7();
const MEMBER = uuidv7();

let rig: GrantRig;
let store: GrantStore;
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());

async function open(add: Parameters<typeof proposeAudiences>[2], s: GrantStore = store) {
  const proposal = proposeAudiences(s.read(), rig.inst, add)!;
  const r = await approveProposal({
    store: s,
    proposal,
    channel: rig.channel,
    deviceKey: rig.device,
    keyDir: rig.keyDir,
    hints: rig.hints,
  });
  expect(r.result).toBe("allowed");
}
const openGroup = () => open({ groups: [{ conversation_id: GROUP, name: "Project chat" }] });
const rowId = (kind: "group" | "friends"): string =>
  store.read().effective!.audiences.find((r) => r.kind === kind)!.audience_id;

const att = (o: Partial<AudienceAttestation> = {}): AudienceAttestation => ({
  sender_relation: "group_member",
  group_ask: { conversation_id: GROUP, sender_id: MEMBER, member_now: true },
  mentions_this_ai: true,
  default_responder: false,
  host: "claude-code",
  native_session_id: rig.inst.source!.native_session_id,
  ...o,
});
const ask = (o: Partial<GrantEvalInput> = {}, s: GrantStore = store) =>
  evaluateGrant(s, {
    sender: { id: MEMBER, type: "human" },
    conversation_id: GROUP,
    conversation_type: "group",
    project_dir: rig.project,
    host_levels: ALL_SUPPORTED,
    audience: att(),
    ...o,
  });

describe("A5.4: a member of an opened group", () => {
  it("is admitted at Ask by the group's row, with no network and charged to themself", async () => {
    await openGroup();
    const r = ask();
    expect(r).toMatchObject({
      ok: true,
      level: "ask",
      tool_network: false,
      charged_actors: [MEMBER],
      grants: [{ grant_id: rowId("group"), rev: 1 }],
    });
  });

  it("a restriction's budget lowers the row's preset, as it lowers a person row's", async () => {
    await openGroup();
    expect(ask()).toMatchObject({ ok: true, budget: "heavy" });
    expect(ask({ restrictions: { budget: "light" } })).toMatchObject({ ok: true, budget: "light" });
    expect(ask({ restrictions: { allowed: false } }).ok).toBe(false);
  });

  it("the group's default responder still answers under the group row", async () => {
    await openGroup();
    expect(ask({ audience: att({ mentions_this_ai: false, default_responder: true }) }).ok).toBe(
      true,
    );
  });
});

describe("A5.4: refused, and no task starts", () => {
  beforeEach(openGroup);
  const cases: Array<[string, () => Partial<GrantEvalInput>]> = [
    [
      "a group that was not opened",
      () => ({
        conversation_id: OTHER_GROUP,
        audience: att({
          group_ask: { conversation_id: OTHER_GROUP, sender_id: MEMBER, member_now: true },
        }),
      }),
    ],
    ["another opened group's id in the statement", () => ({ conversation_id: OTHER_GROUP })],
    ["a direct chat", () => ({ conversation_id: DM, conversation_type: "dm" })],
    [
      "a claim of membership the server does not make",
      () => ({ audience: att({ group_ask: undefined }) }),
    ],
    [
      "a statement about somebody else",
      () => ({
        audience: att({
          group_ask: { conversation_id: GROUP, sender_id: uuidv7(), member_now: true },
        }),
      }),
    ],
    [
      "a member removed one message ago",
      () => ({
        audience: att({
          group_ask: { conversation_id: GROUP, sender_id: MEMBER, member_now: false },
        }),
      }),
    ],
    ["no mention", () => ({ audience: att({ mentions_this_ai: false }) })],
    ["an AI sender", () => ({ sender: { id: MEMBER, type: "agent" }, origin_human_id: uuidv7() })],
    [
      "an AI relaying for a member",
      () => ({ sender: { id: uuidv7(), type: "agent" }, origin_human_id: MEMBER }),
    ],
    ["an unknown origin", () => ({ origin_human_id: uuidv7() })],
    [
      "a person the owner blocked (the server's restriction)",
      () => ({ restrictions: { allowed: false } }),
    ],
    ["another session", () => ({ audience: att({ native_session_id: "another-session" }) })],
    ["another host", () => ({ audience: att({ host: "codex" }) })],
    ["another project", () => ({ project_dir: path.join(rig.root, "elsewhere") })],
  ];
  for (const [name, o] of cases)
    it(name, () => {
      expect(ask(o()).ok).toBe(false);
    });

  it("@all alone is not a mention of this AI, but it reaches the AI", () => {
    const a = attestationFor({
      aiId: uuidv7(),
      relation: "group_member",
      groupAsk: { conversation_id: GROUP, sender_id: MEMBER, member_now: true },
      mentions: [],
      mentionAll: true,
      wakeReason: "mention",
      host: "claude-code",
      nativeSessionId: rig.inst.source!.native_session_id,
    });
    expect(a).toMatchObject({
      mentions_this_ai: false,
      default_responder: false,
      mention_all: true,
    });
    expect(ask({ audience: a }).ok).toBe(true);
  });

  it("a reply that names nobody is not a mention", () => {
    const a = attestationFor({
      aiId: uuidv7(),
      relation: "group_member",
      groupAsk: { conversation_id: GROUP, sender_id: MEMBER, member_now: true },
      mentions: [],
      mentionAll: false,
      wakeReason: "mention",
      host: "claude-code",
      nativeSessionId: rig.inst.source!.native_session_id,
    });
    expect(ask({ audience: a }).ok).toBe(false);
  });

  it("the default-responder route with @all is refused", () => {
    const a = attestationFor({
      aiId: uuidv7(),
      relation: "group_member",
      groupAsk: { conversation_id: GROUP, sender_id: MEMBER, member_now: true },
      mentions: [],
      mentionAll: true,
      wakeReason: "default_responder",
      host: "claude-code",
      nativeSessionId: rig.inst.source!.native_session_id,
    });
    expect(a.default_responder).toBe(false);
  });

  it("an excluded person", () => {
    expect(
      store.narrow(rig.device, {
        kind: "audience_exclude",
        actor_id: MEMBER,
        baoboo_id: "12345678",
      }).ok,
    ).toBe(true);
    expect(ask()).toMatchObject({ ok: false, reason: "not_allowed" });
  });

  it("Ask is not available on this computer", () => {
    expect(ask({ host_levels: { ...ALL_SUPPORTED, ask: { state: "unsupported" } } })).toMatchObject(
      { ok: false, reason: "level_unsupported" },
    );
  });
});

describe("A5.7: how a row ends", () => {
  beforeEach(openGroup);
  it("Stop for that group, from the next message", () => {
    expect(ask().ok).toBe(true);
    expect(store.narrow(rig.device, { kind: "audience_off", audience_id: rowId("group") }).ok).toBe(
      true,
    );
    expect(ask().ok).toBe(false);
  });
  it("stopping sharing", () => {
    expect(store.narrow(rig.device, { kind: "stop" }).ok).toBe(true);
    expect(ask()).toMatchObject({ ok: false, reason: "sharing_stopped" });
  });
  it("a tampered document serves nobody", () => {
    const f = path.join(rig.dir, "grants.json");
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("Project chat", "Project chaT"));
    expect(ask()).toMatchObject({ ok: false, reason: "grant_store_unavailable" });
  });
  it("a bad signature serves nobody", () => {
    const f = path.join(rig.dir, "grants.json");
    const j = JSON.parse(fs.readFileSync(f, "utf8")) as { sig: { sig: string } };
    j.sig.sig = `${j.sig.sig.startsWith("A") ? "B" : "A"}${j.sig.sig.slice(1)}`;
    fs.writeFileSync(f, JSON.stringify(j));
    expect(ask()).toMatchObject({ ok: false, reason: "grant_store_unavailable" });
  });
  it("a restored backup does not bring a stopped group back", () => {
    const backup = path.join(rig.root, "backup");
    fs.cpSync(rig.dir, backup, { recursive: true });
    expect(store.narrow(rig.device, { kind: "audience_off", audience_id: rowId("group") }).ok).toBe(
      true,
    );
    fs.rmSync(rig.dir, { recursive: true });
    fs.cpSync(backup, rig.dir, { recursive: true });
    const again = rig.store();
    expect(again.read().state).toBe("rolled_back");
    expect(ask({}, again).ok).toBe(false);
  });
  it("a stopped row cannot come back in the next document", async () => {
    const id = rowId("group");
    store.narrow(rig.device, { kind: "audience_off", audience_id: id });
    await open({ friends: true });
    expect(store.read().document!.audiences!.some((r) => r.audience_id === id)).toBe(false);
    expect(ask().ok).toBe(false);
  });
  it("sharing another session carries no row across", async () => {
    const moved = {
      ...rig.inst,
      source: { ...rig.inst.source!, native_session_id: "sess-0002-abcd" },
    };
    const p = proposeAddAtAsk(store.read(), moved, [person("Ann", "12345678")])!;
    expect(p.next.audiences ?? []).toEqual([]);
  });
});

describe("A5.4 step 2: person rows first", () => {
  const friend = (o: Partial<AudienceAttestation> = {}) =>
    att({ sender_relation: "friend", group_ask: undefined, ...o });
  it("the friends row lets a friend ask in a direct chat, with no window of their own", async () => {
    await open({ friends: true });
    expect(ask({ conversation_id: DM, conversation_type: "dm", audience: friend() })).toMatchObject(
      {
        ok: true,
        grants: [{ grant_id: rowId("friends") }],
      },
    );
  });
  it("after Stop for a group, a friend relying on the friends row gets no answer there either (step 18)", async () => {
    await open({ friends: true });
    const inGroup = friend({ mentions_this_ai: true });
    expect(ask({ audience: inGroup }).ok).toBe(true);
    expect(ask({ audience: { ...inGroup, group_stopped: true } })).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
  });
  it("somebody the server does not call a friend gets nothing from it", async () => {
    await open({ friends: true });
    expect(
      ask({
        conversation_id: DM,
        conversation_type: "dm",
        audience: friend({ sender_relation: "stranger" }),
      }).ok,
    ).toBe(false);
  });
  it("a person's own row decides, also when it refuses", async () => {
    await open({ friends: true });
    const ann = person("Ann", "12345678");
    expect(await rig.add([ann], { store })).toBe("allowed");
    const g = store.read().effective!.grants[0]!;
    expect(
      store.narrow(rig.device, {
        kind: "lower",
        grant_id: g.grant_id,
        expires_at: new Date(Date.now() + 1000).toISOString(),
      }).ok,
    ).toBe(true);
    const later = ask({
      sender: { id: ann.actor_id, type: "human" },
      conversation_id: DM,
      conversation_type: "dm",
      audience: friend(),
      now: Date.now() + 60_000,
    });
    expect(later).toMatchObject({ ok: false, reason: "grant_expired" });
  });
  it("taking a person's access away also takes them off the friends row", async () => {
    await open({ friends: true });
    const ann = person("Ann", "12345678");
    await rig.add([ann], { store });
    const g = store.read().effective!.grants[0]!;
    expect(store.narrow(rig.device, { kind: "revoke", grant_id: g.grant_id }).ok).toBe(true);
    expect(
      ask({
        sender: { id: ann.actor_id, type: "human" },
        conversation_id: DM,
        conversation_type: "dm",
        audience: friend(),
      }),
    ).toMatchObject({ ok: false, reason: "not_allowed" });
  });
  it("a row never gives more than Ask, whatever the person's own row says elsewhere", async () => {
    await openGroup();
    const r = ask();
    expect(r.ok && r.level).toBe("ask");
  });
  it("the owner's account gets nothing from a row it does not hold (the owner has its own path)", async () => {
    await open({ friends: true });
    const r = ask({
      sender: { id: rig.inst.owner_id, type: "human" },
      conversation_id: DM,
      conversation_type: "dm",
      audience: att({ sender_relation: "owner", group_ask: undefined }),
    });
    expect(r).toMatchObject({ ok: false, reason: "no_grant" });
  });
});

describe("stage 1 is Claude Code only: a Codex session", () => {
  it("an audience row never admits anyone to it", async () => {
    await openGroup();
    expect(ask({ audience: att({ host: "codex" }) }).ok).toBe(false);
  });
});

describe("several AIs of one owner in a group (PLAN 26.41)", () => {
  it("each AI answers from its own session: a row of one AI says nothing about another's session", async () => {
    await openGroup();
    const second = makeGrantRig();
    second.inst.source = { ...second.inst.source!, native_session_id: "sess-0002-abcd" };
    try {
      const s2 = second.store();
      const p = proposeAudiences(s2.read(), second.inst, {
        groups: [{ conversation_id: GROUP, name: "Project chat" }],
      })!;
      const out = await approveProposal({
        store: s2,
        proposal: p,
        channel: second.channel,
        deviceKey: second.device,
        keyDir: second.keyDir,
        hints: second.hints,
      });
      expect(out.result).toBe("allowed");
      expect(ask().ok).toBe(true);
      const theirs = evaluateGrant(s2, {
        sender: { id: MEMBER, type: "human" },
        conversation_id: GROUP,
        conversation_type: "group",
        project_dir: second.project,
        host_levels: ALL_SUPPORTED,
        audience: att({ native_session_id: second.inst.source!.native_session_id }),
      });
      expect(theirs.ok).toBe(true);
      expect(
        ask({ audience: att({ native_session_id: second.inst.source!.native_session_id }) }).ok,
      ).toBe(false);
    } finally {
      second.cleanup();
    }
  });
  it("an AI mentioning another AI of the same owner is not admitted by a row: the hop and budget rules stay where they are", async () => {
    await openGroup();
    const r = ask({
      sender: { id: uuidv7(), type: "agent" },
      origin_human_id: rig.inst.owner_id,
      audience: att({ sender_relation: "owner_agent" }),
    });
    expect(r.ok).toBe(false);
  });
});
