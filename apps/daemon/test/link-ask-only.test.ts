// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { offerLevelsForTests } from "../src/tasks/admission.js";
import { v7 as uuidv7 } from "uuid";
import { AudienceRowSchema, type AudienceAttestation } from "@baoboo/protocol";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { evaluateGrant, type GrantEvalInput } from "../src/session-bind/grants-eval.js";
import { proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const DM = uuidv7();
const LINK_FRIEND = person("Lin", "55501234");

let rig: GrantRig;
let store: GrantStore;
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());

async function openFriendsRow() {
  const r = await approveProposal({
    store,
    proposal: proposeAudiences(store.read(), rig.inst, { friends: true })!,
    channel: rig.channel,
    deviceKey: rig.device,
    keyDir: rig.keyDir,
    hints: rig.hints,
  });
  expect(r.result).toBe("allowed");
}
const friendSays = (o: Partial<GrantEvalInput> = {}) =>
  evaluateGrant(store, {
    sender: { id: LINK_FRIEND.actor_id, type: "human" },
    conversation_id: DM,
    conversation_type: "dm",
    project_dir: rig.project,
    host_levels: ALL_SUPPORTED,
    audience: {
      sender_relation: "friend",
      mentions_this_ai: true,
      default_responder: false,
      host: "claude-code",
      native_session_id: rig.inst.source!.native_session_id,
    } satisfies AudienceAttestation,
    ...o,
  });

describe("a link friend is at Ask until the owner raises them", () => {
  it("the friends row (all a link friend has) admits at Ask only, with no network", async () => {
    await openFriendsRow();
    expect(friendSays()).toMatchObject({ ok: true, level: "ask", tool_network: false });
  });

  it("no document can carry the friends row above Ask", async () => {
    await openFriendsRow();
    const row = store.read().effective!.audiences.find((a) => a.kind === "friends")!;
    expect(AudienceRowSchema.safeParse(row).success).toBe(true);
    for (const level of ["sandbox", "codrive"])
      expect(AudienceRowSchema.safeParse({ ...row, level }).success, level).toBe(false);
  });

  it("the first grant is at Ask; only the owner's own change raises it, and then that level stands", async () => {
    await openFriendsRow();
    expect(await rig.add([LINK_FRIEND], { store })).toBe("allowed");
    expect(store.read().effective!.grants[0]).toMatchObject({ level: "ask" });
    expect(friendSays()).toMatchObject({ ok: true, level: "ask" });
    rig.answer.allow = false;
    expect(await rig.change(LINK_FRIEND.actor_id, { level: "sandbox" }, { store })).not.toBe(
      "allowed",
    );
    expect(friendSays()).toMatchObject({ ok: true, level: "ask" });
    rig.answer.allow = true;
    expect(await rig.change(LINK_FRIEND.actor_id, { level: "sandbox" }, { store })).toBe("allowed");
    expect(friendSays()).toMatchObject({ ok: true, level: "sandbox" });
  });
});

beforeAll(() => offerLevelsForTests(["ask", "sandbox", "codrive"]));
afterAll(() => offerLevelsForTests(undefined));
