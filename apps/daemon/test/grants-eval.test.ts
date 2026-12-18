// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { beforeAll, afterAll, afterEach, describe, expect, it } from "vitest";
import { offerLevelsForTests } from "../src/tasks/admission.js";
import { v7 as uuidv7 } from "uuid";
import {
  evaluateChatOnly,
  evaluateGrant,
  legacyLiveDeliveryAllowed,
} from "../src/session-bind/grants-eval.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";
import type { HostLevels } from "@baoboo/protocol";

let rig: GrantRig | undefined;
afterEach(() => {
  rig?.cleanup();
  rig = undefined;
});
const BOB = person("Bob", "23456789");
const CAROL = person("Carol", "34567890");
const RELAY_AI = person("Relay", "45678901");
const DM = uuidv7();
const GROUP = uuidv7();

async function withLevels(): Promise<GrantRig> {
  const r = (rig = makeGrantRig());
  await r.add([BOB, CAROL, RELAY_AI]);
  expect(await r.change(BOB.actor_id, { level: "codrive" })).toBe("allowed");
  expect(await r.change(CAROL.actor_id, { level: "sandbox" })).toBe("allowed");
  return r;
}
const ev = (
  r: GrantRig,
  x: Partial<Parameters<typeof evaluateGrant>[1]> & {
    sender: Parameters<typeof evaluateGrant>[1]["sender"];
  },
) =>
  evaluateGrant(r.store(), {
    conversation_id: DM,
    conversation_type: "dm",
    project_dir: r.project,
    host_levels: ALL_SUPPORTED,
    ...x,
  });

describe("evaluateGrant", () => {
  it("gives exactly the signed level, budget and revisions, and the epoch to re-validate against", async () => {
    const r = await withLevels();
    const res = ev(r, { sender: { id: BOB.actor_id, type: "human" } });
    expect(res).toMatchObject({
      ok: true,
      level: "codrive",
      budget: "standard",
      tool_network: false,
      epoch: 3,
      charged_actors: [BOB.actor_id],
    });
    if (res.ok) expect(res.grants).toEqual([{ grant_id: expect.any(String), rev: 2 }]);
  });

  it("server restrictions only ever narrow: a 'heavy co-drive with network' restriction changes nothing upward", async () => {
    const r = await withLevels();
    const carol = { sender: { id: CAROL.actor_id, type: "human" as const } };
    expect(
      ev(r, {
        ...carol,
        restrictions: { level: "codrive", budget: "heavy", tool_network: true, allowed: true },
      }),
    ).toMatchObject({
      ok: true,
      level: "sandbox",
      budget: "standard",
      tool_network: false,
    });
    expect(ev(r, { ...carol, restrictions: { level: "ask", budget: "light" } })).toMatchObject({
      ok: true,
      level: "ask",
      budget: "light",
    });
    expect(ev(r, { ...carol, restrictions: { allowed: false } })).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      ev(r, {
        sender: { id: uuidv7(), type: "human" },
        restrictions: { allowed: true, level: "codrive" },
      }),
    ).toMatchObject({
      ok: false,
      reason: "no_grant",
    });
  });

  it("a relay needs a grant for the sending AI AND the origin person, gets the lower of both, never above Sandbox", async () => {
    const r = await withLevels();
    const relay = { sender: { id: RELAY_AI.actor_id, type: "agent" as const } };
    expect(ev(r, relay)).toMatchObject({ ok: false, reason: "origin_human_required" });
    expect(ev(r, { ...relay, origin_human_id: uuidv7() })).toMatchObject({
      ok: false,
      reason: "no_grant",
    });
    expect(ev(r, { ...relay, origin_human_id: BOB.actor_id })).toMatchObject({
      ok: true,
      level: "ask",
      charged_actors: [RELAY_AI.actor_id, BOB.actor_id],
    });
    await r.change(RELAY_AI.actor_id, { level: "codrive" });
    expect(ev(r, { ...relay, origin_human_id: BOB.actor_id })).toMatchObject({
      ok: true,
      level: "sandbox",
    });
  });

  it("a broad co-drive grant gives Sandbox in a group; co-drive in a group needs a grant naming that group", async () => {
    const r = await withLevels();
    const bob = { sender: { id: BOB.actor_id, type: "human" as const } };
    expect(ev(r, { ...bob, conversation_id: GROUP, conversation_type: "group" })).toMatchObject({
      ok: true,
      level: "sandbox",
    });
    expect(await r.add([BOB], { conversation_id: GROUP })).toBe("allowed");
    expect(await r.change(BOB.actor_id, { level: "codrive", scope_conversation_id: GROUP })).toBe(
      "allowed",
    );
    expect(ev(r, { ...bob, conversation_id: GROUP, conversation_type: "group" })).toMatchObject({
      ok: true,
      level: "codrive",
    });
  });

  it("the owner's own account has no exemption", async () => {
    const r = await withLevels();
    expect(ev(r, { sender: { id: r.inst.owner_id, type: "human" } })).toMatchObject({
      ok: false,
      reason: "no_grant",
    });
    await r.add([{ actor_id: r.inst.owner_id, baoboo_id: "11112222", name: "Zoe" }]);
    expect(r.shown.at(-1)!.question).toBe("Let yourself ask Pip from your other devices?");
    expect(ev(r, { sender: { id: r.inst.owner_id, type: "human" } })).toMatchObject({
      ok: true,
      level: "ask",
    });
    expect(await r.change(r.inst.owner_id, { level: "codrive" })).toBe("allowed");
    expect(r.shown.at(-1)!.kind).toBe("codrive");
    expect(r.shown.at(-1)!.note).toContain("not even you");
  });

  it("a level this computer does not support is refused, never answered at another level", async () => {
    const r = await withLevels();
    const askOnly: HostLevels = {
      ask: { state: "supported" },
      sandbox: { state: "unverified" },
      codrive: { state: "unsupported" },
    };
    expect(
      ev(r, { sender: { id: CAROL.actor_id, type: "human" }, host_levels: askOnly }),
    ).toMatchObject({ ok: false, reason: "level_unsupported" });
  });

  it("damaged, rolled back or stopped stores serve nobody", async () => {
    const r = await withLevels();
    const bob = { sender: { id: BOB.actor_id, type: "human" as const } };
    r.store().narrow(r.device, { kind: "stop" });
    expect(ev(r, bob)).toMatchObject({ ok: false, reason: "sharing_stopped" });
    const good = fs.readFileSync(path.join(r.dir, "grants.json"));
    fs.writeFileSync(path.join(r.dir, "grants.json"), "{}");
    expect(ev(r, bob)).toMatchObject({
      ok: false,
      reason: "grant_store_unavailable",
      store_state: "damaged",
    });
    fs.writeFileSync(path.join(r.dir, "grants.json"), good);
    fs.rmSync(path.join(r.dir, "revocations.json"));
    expect(ev(r, bob)).toMatchObject({
      ok: false,
      reason: "grant_store_unavailable",
      store_state: "rolled_back",
    });
  });
});

describe("chat-only AIs", () => {
  it("apply only when nothing is stored and there is neither a session nor a folder", async () => {
    const r = (rig = makeGrantRig());
    const x = {
      has_source: false,
      has_project_dir: false,
      sender: { id: BOB.actor_id, type: "human" as const },
      sender_friend_approved: true,
    };
    expect(evaluateChatOnly(r.store(), x)).toMatchObject({
      ok: true,
      level: "ask",
      budget: "standard",
    });
    expect(evaluateChatOnly(r.store(), { ...x, has_project_dir: true })).toMatchObject({
      ok: false,
    });
    expect(evaluateChatOnly(r.store(), { ...x, restrictions: { budget: "heavy" } })).toMatchObject({
      ok: true,
      budget: "standard",
    });
    await r.add([CAROL]);
    expect(evaluateChatOnly(r.store(), x)).toMatchObject({ ok: false, reason: "no_grant" });
  });
});

describe("the old live path can only narrow the grants (legacyLiveDeliveryAllowed)", () => {
  it("no grant store: the old rules alone; any grant store: live delivery only under a co-drive grant", async () => {
    const r = (rig = makeGrantRig());
    const x = (id: string, o: Partial<Parameters<typeof legacyLiveDeliveryAllowed>[1]> = {}) =>
      legacyLiveDeliveryAllowed(r.store(), {
        sender: { id, type: "human" },
        conversation_id: DM,
        conversation_type: "dm",
        project_dir: r.project,
        ...o,
      });
    expect(x(BOB.actor_id)).toEqual({ allowed: true, why: "no_grant_store" });
    await r.add([BOB, CAROL]);
    expect(x(BOB.actor_id)).toMatchObject({ allowed: false });
    expect(x(r.inst.owner_id)).toMatchObject({ allowed: false });
    await r.change(BOB.actor_id, { level: "codrive" });
    expect(x(BOB.actor_id)).toEqual({ allowed: true, why: "codrive_grant" });
    expect(x(BOB.actor_id, { conversation_type: "group", conversation_id: GROUP })).toMatchObject({
      allowed: false,
    });
    expect(x(BOB.actor_id, { project_dir: path.join(r.root, "other") })).toMatchObject({
      allowed: false,
    });
    const g = r
      .store()
      .read()
      .effective!.grants.find((y) => y.grantee === BOB.actor_id)!;
    r.store().narrow(r.device, { kind: "lower", grant_id: g.grant_id, level: "sandbox" });
    expect(x(BOB.actor_id)).toMatchObject({ allowed: false });
    fs.writeFileSync(path.join(r.dir, "grants.json"), "broken");
    expect(x(BOB.actor_id)).toMatchObject({ allowed: false, why: "grant_store_unavailable" });
    fs.rmSync(path.join(r.dir, "grants.json"));
    expect(x(BOB.actor_id)).toMatchObject({ allowed: false });
  });
});

beforeAll(() => offerLevelsForTests(["ask", "sandbox", "codrive"]));
afterAll(() => offerLevelsForTests(undefined));
