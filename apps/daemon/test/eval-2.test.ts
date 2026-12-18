// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { attestationFor } from "../src/session-bind/grants-audience.js";
import { evaluateGrant } from "../src/session-bind/grants-eval.js";
import { proposeAddAtAsk, proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const DM = uuidv7();
const AI = uuidv7();

let rig: GrantRig;
let store: GrantStore;
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());

async function approve(p: ReturnType<typeof proposeAudiences>) {
  const r = await approveProposal({
    store,
    proposal: p!,
    channel: rig.channel,
    deviceKey: rig.device,
    keyDir: rig.keyDir,
    hints: rig.hints,
  });
  expect(r.result).toBe("allowed");
}
const fromClaim = (senderId: string, linkConfirmEach?: string[]) =>
  attestationFor({
    aiId: AI,
    relation: "friend",
    mentions: [],
    mentionAll: false,
    wakeReason: "message",
    host: "claude-code",
    nativeSessionId: rig.inst.source!.native_session_id,
    linkConfirmEach,
    senderId,
    originHumanId: null,
  });
const ask = (who: string, linkConfirmEach?: string[]) =>
  evaluateGrant(store, {
    sender: { id: who, type: "human" },
    conversation_id: DM,
    conversation_type: "dm",
    project_dir: rig.project,
    host_levels: ALL_SUPPORTED,
    audience: fromClaim(who, linkConfirmEach),
  });

describe("a link joiner under the share's friends row", () => {
  it("the claim's ids become the narrowing flag only for the person they name (any case)", () => {
    const bea = uuidv7();
    expect(fromClaim(bea, [bea.toUpperCase()]).link_confirm_each).toBe(true);
    expect(fromClaim(bea, [uuidv7()]).link_confirm_each).toBeUndefined();
    expect(fromClaim(bea).link_confirm_each).toBeUndefined();
  });

  it("on: the first question is admitted at Ask with no window of their own", async () => {
    await approve(proposeAudiences(store.read(), rig.inst, { friends: true }));
    expect(ask(uuidv7())).toMatchObject({ ok: true, level: "ask" });
  });

  it("off: no_grant (the first-grant window opens), and after the owner's Allow there their own row admits them", async () => {
    await approve(proposeAudiences(store.read(), rig.inst, { friends: true }));
    const bea = person("Bea", "23456789");
    const off = ask(bea.actor_id, [bea.actor_id]);
    expect(off).toMatchObject({ ok: false, reason: "no_grant" });
    await approve(proposeAddAtAsk(store.read(), rig.inst, [bea]));
    expect(ask(bea.actor_id, [bea.actor_id])).toMatchObject({ ok: true, level: "ask" });
  });

  it("no friends row signed: 'on' admits nobody (a forged or server-only setting is not authority)", () => {
    expect(ask(uuidv7())).toMatchObject({ ok: false });
  });
});

describe("this computer says it reads link_confirm_each", () => {
  it("declares linkask.v1 next to asklink.v1 and grants.audience.v1", async () => {
    const { DEFAULT_CAPABILITIES } = await import("../src/core/realtime.js");
    expect(DEFAULT_CAPABILITIES).toEqual(
      expect.arrayContaining(["linkask.v1", "asklink.v1", "grants.audience.v1"]),
    );
  });
});
