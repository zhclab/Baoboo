// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import {
  computerAskFacts,
  evaluateOnComputer,
  type ComputerAskInput,
} from "../src/session-bind/grants-audience.js";
import { proposeAddAtAsk, proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const ON = { BAOBOO_ASK_RULE: "1" } as NodeJS.ProcessEnv;
const GROUP = uuidv7();
const OTHER = uuidv7();
const HOUR = 3_600_000;

let rig: GrantRig;
let store: GrantStore;
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());

async function approve(proposal: Parameters<typeof approveProposal>[0]["proposal"]) {
  const r = await approveProposal({
    store,
    proposal,
    channel: rig.channel,
    deviceKey: rig.device,
    keyDir: rig.keyDir,
    hints: rig.hints,
  });
  expect(r.result).toBe("allowed");
}
const openFriends = () => approve(proposeAudiences(store.read(), rig.inst, { friends: true })!);

const ann = person("Ann", "12345678");
const input = (o: Partial<ComputerAskInput> = {}): ComputerAskInput => ({
  sender: { id: ann.actor_id, type: "human" },
  conversation_id: GROUP,
  conversation_type: "group",
  project_dir: rig.project,
  host_levels: ALL_SUPPORTED,
  only_confirmed: false,
  group_stopped: false,
  ...o,
});
const ask = (o: Partial<ComputerAskInput> = {}) => evaluateOnComputer(ON, store.read(), input(o));

describe("a person a link holds, on the computer", () => {
  it("held with no row of their own: waits for the owner even with a live friends row (the pin's link confirmation)", async () => {
    await openFriends();
    expect(ask()).toMatchObject({ ok: true });
    expect(ask({ link_held: true })).toMatchObject({ ok: false, reason: "no_grant" });
    expect(computerAskFacts(store.read(), input({ link_held: true })).facts).toMatchObject({
      only_confirmed: true,
      confirmed: false,
    });
  });

  it("held, carried by an AI: the person carried is the one checked", async () => {
    await openFriends();
    expect(
      ask({
        link_held: true,
        sender: { id: uuidv7(), type: "agent" },
        origin_human_id: ann.actor_id,
      }),
    ).toMatchObject({ ok: false, reason: "no_grant" });
  });

  it("held with a live signed row: asks under it", async () => {
    await openFriends();
    await approve(proposeAddAtAsk(store.read(), rig.inst, [ann])!);
    expect(ask({ link_held: true })).toMatchObject({ ok: true, level: "ask" });
  });

  it("WIDER 1: the row is checked when the person asks, not when it was moved", async () => {
    await openFriends();
    const t0 = Date.now();
    await approve(
      proposeAddAtAsk(store.read(), rig.inst, [ann], {
        expires_at: new Date(t0 + HOUR).toISOString(),
      })!,
    );
    expect(ask({ link_held: true, now: t0 + 60_000 })).toMatchObject({ ok: true });
    expect(ask({ link_held: true, now: t0 + 2 * HOUR })).toMatchObject({
      ok: false,
      reason: "no_grant",
    });
  });

  it("WIDER 2: an expired row for this chat refuses beside a live every-chat row; other chats keep the every-chat row", async () => {
    await openFriends();
    const t0 = Date.now();
    await approve(proposeAddAtAsk(store.read(), rig.inst, [ann])!);
    await approve(
      proposeAddAtAsk(store.read(), rig.inst, [ann], {
        conversation_id: GROUP,
        expires_at: new Date(t0 + HOUR).toISOString(),
      })!,
    );
    const later = t0 + 2 * HOUR;
    expect(ask({ link_held: true, now: later })).toMatchObject({ ok: false, reason: "no_grant" });
    expect(ask({ link_held: true, now: later, conversation_id: OTHER })).toMatchObject({
      ok: true,
    });
    expect(ask({ link_held: true, now: t0 + 60_000 })).toMatchObject({ ok: true });
  });

  it("not held: a chosen row that has run out refuses, as the pin did; the friends row does not admit past it", async () => {
    await openFriends();
    const t0 = Date.now();
    await approve(
      proposeAddAtAsk(store.read(), rig.inst, [ann], {
        conversation_id: GROUP,
        expires_at: new Date(t0 + HOUR).toISOString(),
      })!,
    );
    expect(ask({ now: t0 + 2 * HOUR })).toMatchObject({ ok: false });
    expect(ask({ now: t0 + 2 * HOUR, conversation_id: OTHER })).toMatchObject({ ok: true });
    expect(ask({ now: t0 + 60_000 })).toMatchObject({ ok: true });
  });
});
