// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { attestationFor } from "../src/session-bind/grants-audience.js";
import { evaluateGrant } from "../src/session-bind/grants-eval.js";
import { proposeAddAtAsk, proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { peerAdmission, judgedAs } from "../src/core/peer-admission.js";
import type { Store } from "../src/core/store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const GROUP = uuidv7();
let rig: GrantRig;
let store: GrantStore;
const AI = uuidv7();
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());
async function approve(proposal: ReturnType<typeof proposeAudiences>) {
  const r = await approveProposal({
    store,
    proposal: proposal!,
    channel: rig.channel,
    deviceKey: rig.device,
    keyDir: rig.keyDir,
    hints: rig.hints,
  });
  expect(r.result).toBe("allowed");
}
const FORMS = {
  name: { mentions: [AI], mentionAll: false, wakeReason: "mention" },
  all: { mentions: [] as string[], mentionAll: true, wakeReason: "mention" },
  default_ai: { mentions: [] as string[], mentionAll: false, wakeReason: "default_responder" },
} as const;
function run(sender: string, relation: string, groupAsk: boolean) {
  const out: Record<string, boolean> = {};
  for (const [k, f] of Object.entries(FORMS)) {
    const audience = attestationFor({
      aiId: AI,
      relation,
      ...f,
      ...(groupAsk
        ? { groupAsk: { conversation_id: GROUP, sender_id: sender, member_now: true } }
        : {}),
      host: "claude-code",
      nativeSessionId: rig.inst.source!.native_session_id,
    });
    out[k] = evaluateGrant(store, {
      sender: { id: sender, type: "human" },
      conversation_id: GROUP,
      conversation_type: "group",
      project_dir: rig.project,
      host_levels: ALL_SUPPORTED,
      audience,
    }).ok;
  }
  return out;
}
const NONE = { mentions: [] as string[], mentionAll: false, wakeReason: "mention" };
function runNone(
  sender: string,
  relation: string,
  groupAsk: boolean,
  conversation_type: "group" | "dm" = "group",
): boolean {
  const audience = attestationFor({
    aiId: AI,
    relation,
    ...NONE,
    ...(groupAsk
      ? { groupAsk: { conversation_id: GROUP, sender_id: sender, member_now: true } }
      : {}),
    host: "claude-code",
    nativeSessionId: rig.inst.source!.native_session_id,
  });
  return evaluateGrant(store, {
    sender: { id: sender, type: "human" },
    conversation_id: GROUP,
    conversation_type,
    project_dir: rig.project,
    host_levels: ALL_SUPPORTED,
    audience,
  }).ok;
}
const ALL_THREE = { name: true, all: true, default_ai: true };
describe("one addressing rule on every row", () => {
  it("group row: name, @all and default AI admitted; addressing nobody refused", async () => {
    await approve(
      proposeAudiences(store.read(), rig.inst, { groups: [{ conversation_id: GROUP, name: "G" }] }),
    );
    const m = uuidv7();
    expect(run(m, "group_member", true)).toEqual(ALL_THREE);
    expect(runNone(m, "group_member", true)).toBe(false);
  });
  it("friends row: the same three; addressing nobody refused in a group, a direct chat needs none", async () => {
    await approve(proposeAudiences(store.read(), rig.inst, { friends: true }));
    const f = uuidv7();
    expect(run(f, "friend", false)).toEqual(ALL_THREE);
    expect(runNone(f, "friend", false)).toBe(false);
    expect(runNone(f, "friend", false, "dm")).toBe(true);
  });
  it("person row: the same three; addressing nobody refused in a group (before: admitted), a direct chat needs none", async () => {
    const p = person("Ann", "12345678");
    await approve(proposeAddAtAsk(store.read(), rig.inst, [p]));
    expect(run(p.actor_id, "friend", false)).toEqual(ALL_THREE);
    expect(runNone(p.actor_id, "friend", false)).toBe(false);
    expect(runNone(p.actor_id, "friend", false, "dm")).toBe(true);
  });
});

describe("a sender that is not a person", () => {
  const X = "0193a5c2-7b1e-7000-8000-00000000a0a1";
  const OWNER_X = "0193a5c2-7b1e-7000-8000-00000000a0ff";
  const admit = (type: string, id = X, originHumanId?: string) =>
    peerAdmission({
      measured: true,
      pinnedOwner: OWNER_X,
      allowed: { allows: (a) => a === X },
      rt: { grantStore: undefined, store: {} as Store },
      input: {
        sender: { id, type },
        conversationId: X,
        conversationType: "group",
        ...(originHumanId ? { originHumanId } : {}),
      },
    });
  it("iot, system and unknown types are judged as an AI: refused without an allowed person, never the owner", () => {
    for (const t of ["agent", "iot", "system", "robot"])
      expect(admit(t), t).toEqual({ ok: false, why: "origin_not_allowed" });
    expect(admit("iot", OWNER_X)).not.toEqual({ ok: true, owner: true });
    expect(admit("human", OWNER_X)).toEqual({ ok: true, owner: true });
    expect(judgedAs("iot")).toBe("agent");
    expect(judgedAs("human")).toBe("human");
  });
});
